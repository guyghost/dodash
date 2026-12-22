import {
	existsSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createFeedJournal, openFeedJournal } from "./feed-storage.mjs";

const head = "a".repeat(64),
	next = "b".repeat(64);
const productId = "SOL-USD",
	sessionId = `LOCAL-STOP-${productId}`;
const slotAt = 1801527090000;
const reserve = { type: "RESERVE", sessionId, productId, revision: 12, slotAt };
function book() {
	return {
		...reserve,
		type: "BOOK",
		sentAt: slotAt + 1,
		receivedAt: slotAt + 50,
		raw: {
			coin: "SOL",
			time: slotAt,
			levels: [[{ px: "99", sz: "2", n: 1 }], [{ px: "100", sz: "3", n: 1 }]],
		},
	};
}
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "feed-storage-")),
		file = join(dir, "feed.sqlite");
	const handles = [];
	onTestFinished(() => {
		for (const journal of handles) journal.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function open() {
		const w = handles.length ? openFeedJournal(file) : createFeedJournal(file);
		handles.push(w);
		return w;
	}
	return { file, open };
}
function alter(file, query) {
	const db = new DatabaseSync(file);
	try {
		db.exec(query);
	} finally {
		db.close();
	}
}

describe("P2.1c V2 — confirmed reading journal", () => {
	it("never creates on reopen or overwrites another SQLite file or sidecar", () => {
		const { file } = fixture();
		expect(() => openFeedJournal(file)).toThrow();
		expect(existsSync(file)).toBe(false);
		writeFileSync(`${file}-wal`, "reserved");
		expect(() => createFeedJournal(file)).toThrow();
		expect(existsSync(file)).toBe(false);
		expect(readFileSync(`${file}-wal`, "utf8")).toBe("reserved");
		rmSync(`${file}-wal`);
		alter(file, "CREATE TABLE delivery_events (seq INTEGER)");
		const before = readFileSync(file);
		expect(() => createFeedJournal(file)).toThrow();
		expect(() => openFeedJournal(file)).toThrow();
		expect(readFileSync(file)).toEqual(before);
		symlinkSync(file, `${file}.link`);
		expect(() => openFeedJournal(`${file}.link`)).toThrow();
	});
	it("preserves order and raw book bytes across products, publication gaps and cold reopening", () => {
		const { open } = fixture(),
			a = open();
		expect(a.snapshot()).toEqual([]);
		const other = {
			...reserve,
			type: "MISS",
			productId: "ETH-USD",
			sessionId: "LOCAL-STOP-ETH-USD",
		};
		const input = book();
		a.append(head, 4, reserve);
		a.append(head, 4, other);
		a.append(head, 5, input);
		input.raw.levels[0][0].px = "x";
		const saved = a.snapshot();
		saved[2].event.raw.levels.length = 0;
		saved.pop();
		a.close();
		expect(() => a.snapshot()).toThrow("CLOSED");
		expect(() => a.append(head, 6, reserve)).toThrow("CLOSED");
		const b = open();
		const end = { type: "END", sessionId, productId, now: slotAt + 600000 };
		b.append(next, 7, end); // seq 6 is the next PUBLISH, not a local reading
		expect(b.snapshot()).toEqual([
			{ head, seq: 4, event: reserve },
			{ head, seq: 4, event: other },
			{ head, seq: 5, event: book() },
			{ head: next, seq: 7, event: end },
		]);
		expect(open().snapshot()).toEqual(b.snapshot());
	});
	it("preserves an unresolved reservation without manufacturing an answer or another attempt", () => {
		const { open } = fixture();
		const a = open();
		a.append(head, 4, reserve);
		a.close();
		const b = open();
		expect(b.snapshot()).toEqual([{ head, seq: 4, event: reserve }]);
		for (const seq of [3, 4, 6])
			expect(() => b.append(head, seq, book())).toThrow("INVALID_SEQUENCE");
		b.append(head, 5, { ...reserve, type: "UNAVAILABLE" });
		expect(open().snapshot()).toEqual(b.snapshot());
	});
	it("retains a confirmed HTTP 429 after the reservation on restart", () => {
		const { open } = fixture(),
			w = open();
		const limit = {
			sessionId,
			productId,
			type: "RATE_LIMIT",
			now: slotAt + 30,
		};
		w.append(head, 4, reserve);
		w.append(head, 5, limit);
		w.close();
		expect(open().snapshot()).toEqual([
			{ head, seq: 4, event: reserve },
			{ head, seq: 5, event: limit },
		]);
	});
	it("refuses PUBLISH, RESET, bad identities, lossy JSON and invalid links without advancing", () => {
		const { open } = fixture();
		const w = open();
		for (const event of [
			{ ...reserve, type: "PUBLISH" },
			{ type: "RESET" },
			{ ...reserve, type: "START" },
			{ ...reserve, sessionId: "OTHER" },
			{ ...reserve, productId: "USD" },
			{ ...reserve, revision: 0 },
			{ ...reserve, slotAt: NaN },
			{ ...book(), raw: { value: Infinity } },
			{ ...book(), raw: undefined },
		])
			expect(() => w.append(head, 4, event)).toThrow();
		for (const [h, seq] of [
			[head, 0],
			[head, 1.5],
			[head, Number.MAX_SAFE_INTEGER + 1],
			[null, 1],
			["abc", 1],
			["z".repeat(64), 1],
		])
			expect(() => w.append(h, seq, reserve)).toThrow();
		expect(open().snapshot()).toEqual([]);
	});
	it("refuses stale writers, including writers with a different product", () => {
		const { open } = fixture(),
			a = open(),
			b = open();
		a.append(head, 4, reserve);
		expect(() =>
			b.append(head, 4, {
				...reserve,
				productId: "BTC-USD",
				sessionId: "LOCAL-STOP-BTC-USD",
			}),
		).toThrow("CONFLICT");
		expect(() => b.snapshot()).toThrow("CONFLICT");
		expect(open().snapshot()).toEqual(a.snapshot());
	});
	it("does not continue on a replaced file", () => {
		const { file, open } = fixture(),
			a = open();
		renameSync(file, `${file}.old`);
		createFeedJournal(file).close();
		expect(() => a.snapshot()).toThrow("CONFLICT");
		expect(() => a.append(head, 4, reserve)).toThrow();
		expect(open().snapshot()).toEqual([]);
	});
	it("rolls back a failed append and does not advance the cached tip", () => {
		const { open } = fixture(),
			w = open();
		w.append(head, 4, reserve);
		const exec = DatabaseSync.prototype.exec;
		const fault = vi
			.spyOn(DatabaseSync.prototype, "exec")
			.mockImplementation(function (text) {
				if (text === "COMMIT") throw Error("INJECTED");
				return exec.call(this, text);
			});
		try {
			expect(() => w.append(head, 5, book())).toThrow("INJECTED");
		} finally {
			fault.mockRestore();
		}
		expect(w.snapshot()).toEqual([{ head, seq: 4, event: reserve }]);
		expect(open().snapshot()).toEqual(w.snapshot());
	});
	it.each([
		"DELETE FROM feed_events WHERE ordinal=1",
		"DELETE FROM feed_events WHERE ordinal=2",
		`UPDATE feed_events SET head='${next}' WHERE ordinal=1`,
		`UPDATE feed_events SET event=json_set(event,'$.raw.levels[0][0].px','98') WHERE ordinal=2`,
		"UPDATE feed_events SET seq=7 WHERE ordinal=2",
		`UPDATE feed_events SET seal='broken' WHERE ordinal=1`,
		"UPDATE feed_control SET ordinal=1",
		`UPDATE feed_control SET seal='broken'`,
		"DROP TABLE feed_events",
	])("rejects external edits on a hot handle and on reopen: %s", (query) => {
		const { file, open } = fixture(),
			w = open();
		w.append(head, 4, reserve);
		w.append(head, 5, book());
		alter(file, query);
		expect(() => w.snapshot()).toThrow();
		expect(() => w.append(head, 6, reserve)).toThrow();
		w.close();
		expect(() => openFeedJournal(file)).toThrow();
	});
	it("rejects truncation even if SQLite would zero-fill an incomplete page", () => {
		const { file, open } = fixture();
		const w = open();
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => w.snapshot()).toThrow();
		expect(() => w.append(head, 4, reserve)).toThrow();
		w.close();
		expect(() => openFeedJournal(file)).toThrow();
	});
});
