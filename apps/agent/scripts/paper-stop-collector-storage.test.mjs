import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	ABC_CONTINUOUS,
	initialPaperStopCollector,
	resolvePaperStopCollector,
} from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	createCollectorJournal,
	openCollectorJournal,
} from "./paper-stop-collector-storage.mjs";

const T = Date.UTC(2026, 11, 23, 9, 40);
const { products } = ABC_CONTINUOUS;
const start = { type: "START", now: T + 60000 };
const reserve = {
	type: "RESERVE_CANDLE",
	productId: products[0],
	revision: 12,
	now: start.now + 1,
};
const receipt = { ...reserve, type: "RESULT_CANDLE", now: start.now + 10 };
const l2 = {
	type: "RESERVE_L2",
	revision: 12,
	slotAt: T + 350000,
	now: T + 350001,
	productId: products[0],
};
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
function batch(revision) {
	const now = revision === 12 ? start.now : T + 360000;
	const positions = Object.fromEntries(products.map((id) => [id, null]));
	positions[products[0]] = {
		side: "LONG",
		quantity: 1,
		enteredAt: T,
		stop: revision === 12 ? 99 : 100,
	};
	return [
		...products.map((productId) => ({
			type: "RESERVE_CANDLE",
			productId,
			revision,
			now,
		})),
		...products.map((productId) => ({
			type: "RESULT_CANDLE",
			productId,
			revision,
			now: now + 10,
		})),
		{
			type: "PUBLISH",
			positions,
			fingerprint: hash(positions),
			revision,
			now: now + 20,
		},
	];
}
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "collector-"));
	const file = join(dir, "journal.db");
	const handles = [];
	onTestFinished(() => {
		for (const handle of handles) handle.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function keep(h) {
		handles.push(h);
		return h;
	}
	return {
		file,
		dir,
		create: () => keep(createCollectorJournal(file)),
		open: (readOnly) => keep(openCollectorJournal(file, readOnly)),
	};
}
function change(file, text) {
	const db = new DatabaseSync(file);
	try {
		db.exec(text);
	} finally {
		db.close();
	}
}

describe("P2.1i V2 — durable collector evidence", () => {
	it("never creates on inspection or resume, overwrites a file or follows a link", () => {
		const { create, open, file } = fixture();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
		expect(existsSync(file)).toBe(false);
		writeFileSync(`${file}-wal`, "reserved");
		expect(create).toThrow();
		expect(existsSync(file)).toBe(false);
		rmSync(`${file}-wal`);
		create().close();
		const bytes = readFileSync(file);
		expect(create).toThrow();
		symlinkSync(file, `${file}.link`);
		expect(() => openCollectorJournal(`${file}.link`)).toThrow();
		expect(readFileSync(file)).toEqual(bytes);
	});
	it("binds events and controls, resumes between observations and replays the second publication without effects", () => {
		const { create, open } = fixture();
		let j = create();
		let state = initialPaperStopCollector(),
			head = hash(["P2.1i-v1", state]);
		const events = [];
		function append(event) {
			const next = j.append(event);
			state = resolvePaperStopCollector(state, event);
			expect(next).toEqual(state);
			events.push(structuredClone(event));
			head = hash([head, events.length, event, state]);
			next.inFlight.length = 0;
			next.totals.candles = 999;
		}
		append(start);
		const first = batch(12);
		for (const e of first) append(e);
		first.at(-1).positions[products[0]].stop = 500;
		append(l2);
		append({
			...l2,
			type: "BOOK",
			now: l2.now + 100,
			bookAt: l2.now + 50,
			bid: 100,
			ask: 101,
		});
		const prefix = j.snapshot();
		prefix.events.length = 0;
		prefix.state.positions[products[0]].quantity = 0;
		j.close();
		expect(() => j.snapshot()).toThrow("CLOSED");
		j = open();
		expect(j.snapshot()).toEqual({ head, seq: events.length, state, events });
		append({ ...l2, type: "MISS", slotAt: T + 355000, now: T + 355501 });
		const crossing = { ...l2, slotAt: T + 360000, now: T + 360000 };
		append(crossing);
		for (const e of batch(13)) append(e);
		append({
			...crossing,
			type: "BOOK",
			bookAt: T + 360010,
			now: T + 360100,
			bid: 98,
			ask: 100,
		});
		const next = { ...l2, slotAt: T + 365000, now: T + 365000, revision: 13 };
		append(next);
		append({ ...next, type: "UNAVAILABLE", now: next.now + 100 });
		append({ type: "END", now: T + 410000 });
		expect(state).toMatchObject({
			status: "ended",
			revision: 13,
			inFlight: [],
			totals: { candles: 8, reads: 3, missed: 1, books: 1, discarded: 2 },
		});
		expect(open(true).snapshot()).toEqual({
			head,
			seq: events.length,
			state,
			events,
		});
		expect(() => open().append(start)).toThrow("TERMINAL");
	});
	it.each(["candle", "L2", "clean public"])(
		"inspects %s without effects, then persists exactly one LOST on writer reopen",
		(kind) => {
			const { file, dir, create, open } = fixture();
			const a = create();
			if (kind === "clean public") {
				a.append({ ...start, public: true });
				a.append(reserve);
				a.append(receipt);
			} else {
				a.append(start);
				if (kind === "L2") {
					for (const e of batch(12)) a.append(e);
					a.append(l2);
				} else a.append(reserve);
			}
			const before = a.snapshot();
			expect(before.state.inFlight).toHaveLength(
				kind === "clean public" ? 0 : 1,
			);
			const bytes = readFileSync(file);
			const reader = open(true);
			expect(reader.append).toBeUndefined();
			expect(reader.snapshot()).toEqual(before);
			reader.close();
			expect(readFileSync(file)).toEqual(bytes);
			expect(readdirSync(dir)).toEqual(["journal.db"]);
			const b = open();
			const snap = b.snapshot();
			expect(snap.seq).toBe(before.seq + 1);
			expect(snap.events).toEqual([
				...before.events,
				{ type: "RECOVER", now: before.events.at(-1).now },
			]);
			expect(snap.state).toMatchObject({
				status: "halted",
				code: "LOST",
				inFlight: before.state.inFlight,
				totals: before.state.totals,
			});
			expect(() => a.append(receipt)).toThrow("CONFLICT");
			expect(() => b.append(start)).toThrow("TERMINAL");
			expect(open().snapshot()).toEqual(snap);
		},
	);
	it.each(["STOP", "RATE_LIMIT"])(
		"keeps %s veto and outstanding charges even after restart",
		(type) => {
			const { create, open } = fixture();
			const a = create();
			a.append(start);
			a.append(reserve);
			const state = a.append({ type, now: receipt.now });
			expect(state).toMatchObject({
				status: "halted",
				code: type,
				totals: { candles: 1 },
			});
			expect(state.inFlight).toHaveLength(1);
			const b = open();
			expect(b.snapshot()).toEqual(a.snapshot());
			expect(() => b.append(receipt)).toThrow("TERMINAL");
		},
	);
	it("rejects a stale reservation after a competing STOP", () => {
		const { create, open } = fixture();
		const a = create();
		a.append(start);
		const b = open();
		b.append({ type: "STOP", now: reserve.now });
		expect(() => a.append(reserve)).toThrow("CONFLICT");
		expect(() => a.snapshot()).toThrow("CONFLICT");
		expect(open(true).snapshot().state.totals.candles).toBe(0);
	});
	it("rolls back both SQL records, retiring the actor before a transport could be invoked", () => {
		const { create, open } = fixture();
		const a = create();
		a.append(start);
		const before = a.snapshot();
		const send = vi.fn();
		const exec = DatabaseSync.prototype.exec;
		const fault = vi
			.spyOn(DatabaseSync.prototype, "exec")
			.mockImplementation(function (text) {
				if (text === "COMMIT") throw Error("INJECTED");
				return exec.call(this, text);
			});
		try {
			expect(() => {
				a.append(reserve);
				send();
			}).toThrow("INJECTED");
		} finally {
			fault.mockRestore();
		}
		expect(send).not.toHaveBeenCalled();
		expect(() => a.snapshot()).toThrow("CLOSED");
		expect(open().snapshot()).toEqual(before);
	});
	it("rejects malformed or lossy payloads but records a model-domain veto", () => {
		const { create, open } = fixture();
		const a = create();
		a.append(start);
		const before = a.snapshot();
		for (const e of [
			{ ...start, type: "RESET" },
			{ ...start, public: false },
			{ ...reserve, body: "private" },
			{ ...reserve, now: NaN },
			{ ...reserve, productId: undefined },
			{ ...l2, type: "BOOK", raw: {} },
		])
			expect(() => a.append(e)).toThrow("INVALID_EVENT");
		expect(a.snapshot()).toEqual(before);
		expect(a.append(receipt)).toMatchObject({
			status: "failed",
			code: "INVALID_SEQUENCE",
		});
		const b = open();
		expect(b.snapshot()).toEqual(a.snapshot());
		expect(() => b.append(reserve)).toThrow("TERMINAL");
	});
	it.each([
		"DELETE FROM collector_log WHERE seq=2",
		"DELETE FROM collector_log WHERE seq=3",
		`UPDATE collector_log SET event=json_set(event,'$.now',1) WHERE seq=1`,
		`UPDATE collector_log SET event=' '||event WHERE seq=2`,
		`UPDATE collector_log SET head='bad' WHERE seq=1`,
		`UPDATE collector_control SET state='{}'`,
		`UPDATE collector_control SET head='bad'`,
		`UPDATE collector_control SET seq=2`,
		"CREATE TABLE other(id INTEGER)",
	])("refuses altered evidence: %s", (text) => {
		const { create, open, file } = fixture();
		const a = create();
		a.append(start);
		a.append(reserve);
		a.append(receipt);
		change(file, text);
		expect(() => a.append({ type: "STOP", now: receipt.now })).toThrow(
			"CONFLICT",
		);
		a.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
	it("detects truncation even in an unused final byte", () => {
		const { file, create, open } = fixture();
		const a = create();
		a.append(start);
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => a.snapshot()).toThrow("CONFLICT");
		a.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
});
