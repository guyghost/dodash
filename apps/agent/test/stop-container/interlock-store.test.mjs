import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { openInterlock } from "./interlock-store.mjs";

const closeAt = Date.UTC(2026, 11, 23, 12),
	slotAt = closeAt + 300_000;
const productId = "BTC-USD";
const position = { side: "LONG", enteredAt: closeAt, quantity: 2, stop: 99 };
const publish = {
	type: "PUBLISH",
	productId,
	position,
	revision: 12,
	closeAt,
	publishedAt: slotAt - 1,
};
const begin = { type: "BEGIN", now: slotAt };
const token = { revision: 12, generation: 1 };
const result = {
	type: "RESULT",
	productId,
	token,
	revision: 13,
	closeAt: slotAt,
	publishedAt: slotAt + 100,
	position: { ...position, stop: 100 },
};
const level = (px) => ({ px: String(px), sz: "3", n: 1 });
const book = {
	type: "BOOK",
	...token,
	productId,
	slotAt,
	sentAt: slotAt + 1,
	receivedAt: slotAt + 30,
	raw: { coin: "BTC", time: slotAt + 5, levels: [[level(98)], [level(99)]] },
};
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "interlock-"));
	const file = join(dir, "interlock.sqlite");
	const connections = new Set();
	const open = (run = "race") => {
		const store = openInterlock(file, run);
		connections.add(store);
		return store;
	};
	const close = (store) => {
		store.close();
		connections.delete(store);
	};
	const db = new DatabaseSync(file);
	onTestFinished(() => {
		for (const c of connections) c.close();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const exits = () =>
		db
			.prepare(
				"SELECT runId,seq,positionId,exit FROM interlock_exit ORDER BY runId",
			)
			.all();
	const first = open();
	expect(first.append(0, publish)).toMatchObject({
		code: "APPLIED",
		seq: 1,
		state: { status: "watching", generation: 1 },
	});
	return { first, open, close, db, exits };
}

describe("P2.1l V2 — SQLite interlock", () => {
	it("serializes competing readers: close wins, stale active and flat results cannot publish after restart", () => {
		const { first, open, close, exits } = fixture();
		const second = open();
		expect(first.append(1, begin)).toMatchObject({
			seq: 2,
			state: { status: "computing", token },
		});
		const a = first.read(),
			b = second.read();
		expect(b).toEqual(a);
		const { state, seq, code } = first.append(a.seq, book);
		expect(code).toBe("APPLIED");
		expect(seq).toBe(3);
		expect(state).toMatchObject({
			status: "closed",
			generation: 2,
			position: null,
			exit: { productId, quantity: 2, vwap: 98, slotAt },
		});
		expect(second.append(b.seq, result)).toEqual({
			seq,
			state,
			code: "CONFLICT",
		});
		expect(second.append(b.seq, structuredClone(book))).toEqual({
			seq,
			state,
			code: "DUPLICATE",
		});
		close(first);
		close(second);
		const cold = open();
		expect(cold.read()).toEqual({ seq, state });
		for (const late of [result, { ...result, position: null }, book])
			expect(cold.append(seq, late)).toEqual({ seq, state, code: "IGNORED" });
		expect(cold.append(0, publish)).toEqual({ seq, state, code: "DUPLICATE" });
		expect(exits()).toEqual([
			{
				runId: "race",
				seq,
				positionId: JSON.stringify([productId, position.side, closeAt]),
				exit: JSON.stringify(state.exit),
			},
		]);
	});
	it("closes before BEGIN, permits only a new run to project the same position again", () => {
		const { first, open, exits } = fixture();
		const { seq, state } = first.append(1, book);
		expect(state.status).toBe("closed");
		expect(first.append(seq, begin)).toEqual({ seq, state, code: "IGNORED" });
		const isolated = open("isolated");
		expect(isolated.read()).toMatchObject({
			seq: 0,
			state: { status: "idle" },
		});
		isolated.append(0, publish);
		expect(isolated.append(1, book).state).toEqual(state);
		expect(exits().map((row) => row.runId)).toEqual(["isolated", "race"]);
	});
	it("publication wins the other race: ignores the old BOOK at the renewed slot", () => {
		const { first, open, exits } = fixture();
		const second = open();
		first.append(1, begin);
		const { seq } = second.read();
		const renewed = first.append(seq, { ...result, publishedAt: slotAt });
		expect(renewed.state).toMatchObject({
			status: "watching",
			generation: 2,
			position: result.position,
		});
		expect(second.append(seq, book).code).toBe("CONFLICT");
		expect(second.append(renewed.seq, book)).toEqual({
			...renewed,
			code: "IGNORED",
		});
		expect(exits()).toEqual([]);
		const current = second.append(renewed.seq, {
			...book,
			revision: 13,
			generation: 2,
		});
		expect(current.state.exit).toMatchObject({
			revision: 13,
			stop: 100,
			vwap: 98,
		});
		expect(exits()).toHaveLength(1);
	});
	it("rolls back both journal and exit on late failure and reconstructs the committed actor before retry", () => {
		const { first, db, exits, open } = fixture();
		first.append(1, begin);
		const before = first.read();
		db.exec(
			`CREATE TRIGGER reject_update BEFORE UPDATE ON interlock_head WHEN EXISTS(SELECT 1 FROM interlock_exit) BEGIN SELECT RAISE(ABORT,'ROLLBACK_TEST'); END`,
		);
		expect(() => first.append(2, book)).toThrow("ROLLBACK_TEST");
		expect(exits()).toEqual([]);
		expect(
			db.prepare("SELECT count(*) AS n FROM interlock_journal").get().n,
		).toBe(2);
		expect(first.read()).toEqual(before);
		const replacement = open();
		expect(replacement.read()).toEqual(before);
		db.exec("DROP TRIGGER reject_update");
		expect(first.append(2, book).state.status).toBe("closed");
		expect(replacement.append(2, book).code).toBe("DUPLICATE");
		expect(exits()).toHaveLength(1);
	});
	it("rejects malformed or lossy inputs without writing a transition", () => {
		const { first, open } = fixture();
		const before = first.read();
		for (const event of [
			null,
			{},
			[],
			{ type: "RESET" },
			{ type: "BEGIN" },
			{ ...begin, now: NaN },
			{ ...book, raw: undefined },
			{ ...result, token: null },
			{ ...publish, debug: true },
		])
			expect(() => first.append(1, event)).toThrow("INVALID_EVENT");
		expect(() => first.append(-1, book)).toThrow("INVALID_SEQUENCE");
		expect(open().read()).toEqual(before);
	});
	it("persists a missed slot and a deliberate halt without inventing an exit", () => {
		const { first, open, exits } = fixture();
		expect(
			first.append(1, { type: "MISS", productId, ...token, slotAt }).state.code,
		).toBe("MISSED");
		const halted = first.append(2, { type: "HALT", now: slotAt + 1 });
		expect(halted.state.status).toBe("halted");
		expect(open().append(3, begin)).toEqual({ ...halted, code: "IGNORED" });
		expect(exits()).toHaveLength(0);
	});
	it.each([
		["gap", "DELETE FROM interlock_journal WHERE seq=1"],
		["null event", "UPDATE interlock_journal SET event='null' WHERE seq=2"],
		[
			"missing event type",
			"UPDATE interlock_journal SET event='{}' WHERE seq=2",
		],
		["head", "UPDATE interlock_head SET seq=0"],
		["missing head", "DELETE FROM interlock_head"],
		["invalid JSON", "UPDATE interlock_journal SET event='{' WHERE seq=2"],
		[
			"unprojected event detail",
			`UPDATE interlock_journal SET event=json_set(event,'$.raw.levels[0][0].sz','4') WHERE seq=2`,
		],
		[
			"intermediate state",
			"UPDATE interlock_journal SET state='{}' WHERE seq=1",
		],
		["exit identity", "UPDATE interlock_exit SET positionId='other'"],
		["exit bytes", "UPDATE interlock_exit SET exit='{}'"],
		["missing exit", "DELETE FROM interlock_exit"],
	])("refuses %s corruption on read, append and reopen", (_name, sql) => {
		const { first, db, open } = fixture();
		expect(first.append(1, book).state.status).toBe("closed");
		db.exec(sql);
		expect(() => first.read()).toThrow("CORRUPT");
		expect(() => first.append(1, book)).toThrow("CORRUPT");
		expect(() => open()).toThrow("CORRUPT");
	});
});
