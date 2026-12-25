import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	begin,
	result as delivery,
	eth,
	frame,
	publish as opening,
	slotAt,
	xrp,
} from "../../../../models/paper-stop-portfolio.fixture.ts";
import { openStopPortfolio } from "./portfolio-store.mjs";

const entry = opening.book.closeAt;
const publish = (trialId) => ({ ...opening, trialId });
const result = (token) => ({ ...delivery, token });
const miss = (productId, time = slotAt) => ({
	type: "MISS",
	productId,
	revision: 15,
	generation: 1,
	slotAt: time,
});
function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "portfolio-"));
	const path = join(directory, "projection.sqlite");
	const connections = new Set();
	function open(id = "double") {
		const store = openStopPortfolio(path, id);
		connections.add(store);
		return store;
	}
	function close(store) {
		store.close();
		connections.delete(store);
	}
	const first = open();
	const db = new DatabaseSync(path);
	onTestFinished(() => {
		for (const c of connections) c.close();
		db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	const exits = (id = "double") =>
		db
			.prepare(
				"SELECT seq,productId,side,enteredAt,exit FROM portfolio_exit WHERE id=? ORDER BY seq",
			)
			.all(id);
	const start = (store = first, id = "double") => {
		expect(store.append(0, publish(id))).toBe("APPLIED");
		expect(store.append(1, begin)).toBe("APPLIED");
		const { state } = store.read();
		expect(state.status).toBe("computing");
		return state.token;
	};
	return { directory, db, first, open, close, exits, start };
}

describe("P2.1p V2 — durable portfolio", () => {
	it("serializes competing readers, reopens between contacts, never reserves twice and preserves both vetoes", () => {
		const { first, open, close, exits, start, db } = fixture();
		const stale = open();
		const token = start();
		const a = first.read(),
			b = stale.read();
		expect(a).toEqual(b);
		expect(first.append(a.seq, frame(eth))).toBe("APPLIED");
		expect(stale.append(b.seq, frame(xrp))).toBe("CONFLICT");
		expect(stale.append(b.seq, frame(eth))).toBe("DUPLICATE");
		close(first);
		close(stale);
		const cold = open();
		expect(cold.read()).toMatchObject({
			seq: 3,
			state: {
				status: "computing",
				locals: { [eth]: { status: "closed" }, [xrp]: { status: "computing" } },
			},
		});
		expect(cold.append(3, begin)).toBe("DUPLICATE");
		expect(cold.append(3, { ...begin, now: slotAt + 1 })).toBe("CONFLICT");
		expect(cold.append(3, miss(eth, slotAt + 5000))).toBe("IGNORED");
		expect(cold.append(3, frame(xrp))).toBe("APPLIED");
		expect(cold.append(4, result(token))).toBe("APPLIED");
		const head = open().read();
		expect(head.seq).toBe(5);
		expect(head.state.status).toBe("reconcileRequired");
		expect(head.state.exits).toHaveLength(2);
		expect(cold.append(5, result(token))).toBe("DUPLICATE");
		expect(
			cold.append(5, { ...result(token), publishedAt: slotAt + 3001 }),
		).toBe("CONFLICT");
		expect(cold.append(5, { type: "HALT", now: slotAt + 3002 })).toBe(
			"IGNORED",
		);
		expect(cold.append(0, publish("double"))).toBe("DUPLICATE");
		expect(cold.read()).toEqual(head);
		expect(
			db
				.prepare(
					"SELECT count(*) n FROM portfolio_journal WHERE eventKey='BEGIN'",
				)
				.get().n,
		).toBe(1);
		expect(
			exits().map((row) => [row.seq, row.productId, row.side, row.enteredAt]),
		).toEqual([
			[3, eth, "LONG", entry],
			[4, xrp, "SHORT", entry],
		]);
		for (const row of exits())
			expect(head.state.exits).toContainEqual(JSON.parse(row.exit));
	});
	it("collides MISS with BOOK and refuses altered raw content without consuming the neighboring position", () => {
		const { first, open, start, exits } = fixture();
		const token = start();
		expect(first.append(2, miss(eth))).toBe("APPLIED");
		expect(first.append(3, frame(eth))).toBe("CONFLICT");
		expect(first.append(3, frame(xrp))).toBe("APPLIED");
		expect(first.append(4, miss(xrp))).toBe("CONFLICT");
		expect(open().append(4, frame(xrp, true, 4))).toBe("CONFLICT");
		expect(open().append(4, frame(xrp))).toBe("DUPLICATE");
		expect(first.append(4, result(token))).toBe("APPLIED");
		expect(exits().map((r) => r.productId)).toEqual([xrp]);
		expect(first.read().state.locals[eth].relay.fast.misses).toBe(1);
	});
	it("rolls back both second BOOK and exit on late failure, retaining the first and no stale actor", () => {
		const { first, start, db, open, exits } = fixture();
		start();
		expect(first.append(2, frame(xrp))).toBe("APPLIED");
		const before = first.read();
		const ledger = exits();
		db.exec(
			`CREATE TRIGGER reject_update BEFORE UPDATE ON portfolio_head WHEN (SELECT count(*) FROM portfolio_exit)=2 BEGIN SELECT RAISE(ABORT,'ROLLBACK_TEST'); END`,
		);
		expect(() => first.append(3, frame(eth))).toThrow("ROLLBACK_TEST");
		expect(exits()).toEqual(ledger);
		expect(first.read()).toEqual(before);
		expect(db.prepare("SELECT count(*) n FROM portfolio_journal").get().n).toBe(
			3,
		);
		db.exec("DROP TRIGGER reject_update");
		const cold = open();
		expect(cold.read()).toEqual(before);
		expect(cold.append(3, frame(eth))).toBe("APPLIED");
		expect(first.append(3, frame(eth))).toBe("DUPLICATE");
		expect(exits()).toHaveLength(2);
	});
	it("isolates trial keys, including identical entry tuples and independent outcomes", () => {
		const { first, start, open, exits } = fixture();
		start();
		const other = open("other");
		expect(other.append(0, publish("double"))).toBe("CONFLICT");
		const token = start(other, "other");
		for (const store of [first, other])
			expect(store.append(2, frame(eth))).toBe("APPLIED");
		expect(other.append(3, frame(xrp, true, 1))).toBe("APPLIED");
		expect(other.append(4, result(token))).toBe("APPLIED");
		expect(open("other").read().state.status).toBe("halted");
		expect(first.read().state.status).toBe("computing");
		expect(exits("other")).toEqual(exits());
		expect(exits()).toHaveLength(1);
	});
	it.each([
		["gap", "DELETE FROM portfolio_journal WHERE seq=2"],
		["head", "UPDATE portfolio_head SET seq=1"],
		["digest", "UPDATE portfolio_head SET digest='other'"],
		[
			"missing event type",
			"UPDATE portfolio_journal SET event='{}' WHERE seq=2",
		],
		["null event", "UPDATE portfolio_journal SET event='null' WHERE seq=1"],
		[
			"intermediate state",
			"UPDATE portfolio_journal SET state='{}' WHERE seq=2",
		],
		["event key", "UPDATE portfolio_journal SET eventKey='other' WHERE seq=1"],
		[
			"raw book",
			`UPDATE portfolio_journal SET event=json_set(event,'$.raw.levels[0][0].sz','4') WHERE seq=3`,
		],
		["identity", "UPDATE portfolio_exit SET enteredAt=0"],
		["missing exit", "DELETE FROM portfolio_exit"],
		["exit bytes", "UPDATE portfolio_exit SET exit='{}'"],
	])(
		"refuses %s corruption without even acknowledging a replay",
		(_name, sql) => {
			const { first, start, open, db } = fixture();
			start();
			expect(first.append(2, frame(eth))).toBe("APPLIED");
			db.exec(sql);
			expect(() => first.read()).toThrow("CORRUPT");
			expect(() => first.append(2, frame(eth))).toThrow("CORRUPT");
			expect(() => open()).toThrow("CORRUPT");
		},
	);
	it("refuses malformed input and unrelated or empty existing databases", () => {
		const { directory, first } = fixture();
		for (const value of [
			null,
			{},
			[],
			{ type: "RESET" },
			{ ...begin, now: Infinity },
		])
			expect(() => first.append(0, value)).toThrow("INVALID_EVENT");
		expect(first.read().seq).toBe(0);
		const path = join(directory, "unrelated.sqlite");
		writeFileSync(path, "");
		expect(() => openStopPortfolio(path, "other")).toThrow();
		expect(readFileSync(path)).toHaveLength(0);
		const db = new DatabaseSync(path);
		db.exec("CREATE TABLE unrelated(id INTEGER PRIMARY KEY)");
		db.close();
		const before = readFileSync(path);
		expect(() => openStopPortfolio(path, "other")).toThrow();
		expect(readFileSync(path)).toEqual(before);
	});
});
