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
import { buildAutonomyPlan, STOP_DAY as grid } from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	createAutonomyJournal,
	openAutonomyJournal,
} from "./paper-stop-autonomy-storage.mjs";
import { simulateAutonomy } from "./paper-stop-autonomy-transport.mjs";

const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const source = hash("synthetic C head");
const plan = buildAutonomyPlan([]);
const start = { type: "SIMULATE", now: grid.startAt - 1 };
const reserve = (index) => ({
	type: "RESERVE",
	index,
	now: plan[index].sendAt,
});
const result = (index) => ({
	type: "RESULT",
	index,
	outcome: "OK",
	now: plan[index].sendAt + 1,
});
function fixture(input = plan) {
	const dir = mkdtempSync(join(tmpdir(), "autonomy-"));
	const file = join(dir, "journal.db");
	const handles = [];
	onTestFinished(() => {
		for (const journal of handles) journal.close();
		rmSync(dir, { recursive: true, force: true });
	});
	function keep(handle) {
		handles.push(handle);
		return handle;
	}
	return {
		file,
		dir,
		create: () => keep(createAutonomyJournal(file, input, source)),
		open: (mode) => keep(openAutonomyJournal(file, input, source, mode)),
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

describe("P2.1g V2 — durable per-attempt admission", () => {
	it("never creates on inspection or resume, overwrites an existing file or follows a link", () => {
		const { create, open, file } = fixture();
		for (const mode of [true, false, "stop"])
			expect(() => open(mode)).toThrow();
		expect(existsSync(file)).toBe(false);
		expect(() => createAutonomyJournal(file, plan, "not a hash")).toThrow();
		writeFileSync(`${file}-wal`, "reserved");
		expect(create).toThrow();
		expect(existsSync(file)).toBe(false);
		rmSync(`${file}-wal`);
		create().close();
		const bytes = readFileSync(file);
		expect(create).toThrow();
		symlinkSync(file, `${file}.link`);
		expect(() => openAutonomyJournal(`${file}.link`, plan, source)).toThrow();
		expect(readFileSync(file)).toEqual(bytes);
	});
	it("binds every event and resulting control to the complete immutable plan and C head", () => {
		const input = structuredClone(plan);
		const { create, file } = fixture(input);
		const j = create();
		let head = hash(["P2.1g-v1", source, plan]),
			seq = 0;
		expect(j.snapshot()).toMatchObject({ head, seq });
		input[0].sendAt++;
		input.at(-1).sendAt++;
		for (const event of [start, reserve(0), result(0)]) {
			const state = j.append(event);
			head = hash([head, ++seq, event, state]);
			expect(j.snapshot()).toEqual({ head, seq, state });
			state.totals.ok = 123;
			state.inFlight.push(77);
		}
		const snap = j.snapshot();
		expect(snap.state).toMatchObject({
			cursor: 1,
			inFlight: [],
			totals: { ok: 1 },
		});
		j.close();
		const tail = structuredClone(plan);
		tail.at(-1).sendAt++;
		for (const mode of [true, false, "stop"]) {
			expect(() => openAutonomyJournal(file, tail, source, mode)).toThrow();
			expect(() =>
				openAutonomyJournal(file, plan, hash("other"), mode),
			).toThrow();
		}
		const reader = openAutonomyJournal(file, plan, source, true);
		try {
			expect(reader.snapshot()).toEqual(snap);
		} finally {
			reader.close();
		}
	});
	it("resumes a clean prefix without another reservation or synthetic recovery event", () => {
		const { create, open } = fixture();
		const a = create();
		a.append(start);
		a.append(reserve(0));
		a.append(result(0));
		const before = a.snapshot();
		a.close();
		const b = open();
		expect(b.snapshot()).toEqual(before);
		expect(b.append(reserve(1))).toMatchObject({
			code: "RESERVED",
			cursor: 2,
			inFlight: [1],
			totals: { candles: 2, ok: 1 },
		});
	});
	it("inspects durable reservations without writing, recovers LOST once and never refunds overlapping charges", () => {
		const { file, dir, create, open } = fixture();
		const j = create();
		j.append(start);
		j.append(reserve(0));
		j.append(reserve(1));
		const before = j.snapshot();
		const bytes = readFileSync(file);
		const reader = open(true);
		expect(reader.append).toBeUndefined();
		expect(reader.snapshot()).toEqual(before);
		reader.close();
		expect(readFileSync(file)).toEqual(bytes);
		expect(readdirSync(dir)).toEqual(["journal.db"]);
		const restart = open();
		const snap = restart.snapshot();
		expect(snap).toMatchObject({
			seq: before.seq + 1,
			state: {
				status: "halted",
				code: "LOST",
				inFlight: [0, 1],
				totals: { candles: 2, ok: 0 },
			},
		});
		expect(() => j.append(result(1))).toThrow("CONFLICT");
		expect(() => restart.append(reserve(2))).toThrow("TERMINAL");
		expect(open().snapshot()).toEqual(snap);
	});
	it("accepts a concurrent STOP during a fake send, not LOST, and rejects late results from the sender", () => {
		const { create, open } = fixture();
		const sender = create();
		sender.append(start);
		let stopped;
		function fakeSend() {
			const stop = open("stop");
			expect(stop.snapshot()).toEqual(sender.snapshot());
			expect(stop.snapshot().state.inFlight).toEqual([0]);
			expect(() => stop.append(result(0))).toThrow("STOP_ONLY");
			expect(stop.append({ type: "STOP", now: result(0).now })).toMatchObject({
				status: "halted",
				code: "STOPPED",
				inFlight: [0],
				totals: { candles: 1, ok: 0 },
			});
			stopped = stop.snapshot();
			return result(0);
		}
		expect(() => simulateAutonomy(sender, { plan }, 1, fakeSend)).toThrow(
			"CONFLICT",
		);
		expect(stopped.seq).toBe(3);
		expect(() => sender.append(result(0))).toThrow("CONFLICT");
		expect(() => sender.snapshot()).toThrow("CONFLICT");
		const b = open();
		expect(b.snapshot()).toEqual(stopped);
		expect(() => b.append(result(0))).toThrow("TERMINAL");
		expect(() => b.append(start)).toThrow("TERMINAL");
	});
	it("refuses a stale writer before a second invocation", () => {
		const { create, open } = fixture();
		const a = create();
		a.append(start);
		const b = open();
		const send = vi.fn();
		function attempt(handle) {
			if (handle.append(reserve(0)).code === "RESERVED") send();
		}
		attempt(a);
		expect(() => attempt(b)).toThrow("CONFLICT");
		expect(send).toHaveBeenCalledOnce();
	});
	it("does not invoke on rollback or expose an uncommitted attempt", () => {
		const { create, open } = fixture();
		const j = create();
		j.append(start);
		const before = j.snapshot();
		const send = vi.fn();
		const exec = DatabaseSync.prototype.exec;
		const fault = vi
			.spyOn(DatabaseSync.prototype, "exec")
			.mockImplementation(function (text) {
				if (text === "COMMIT") throw Error("INJECTED");
				return exec.call(this, text);
			});
		try {
			expect(() => simulateAutonomy(j, { plan }, 1, send)).toThrow("INJECTED");
		} finally {
			fault.mockRestore();
		}
		expect(send).not.toHaveBeenCalled();
		expect(() => j.snapshot()).toThrow("CLOSED");
		expect(open().snapshot()).toEqual(before);
	});
	it("persists a skipped slot without charge and a shared unavailable L2 exactly once", () => {
		const mixed = buildAutonomyPlan(
			[5000, 15000].map((delay) => ({
				productId: grid.products[0],
				slotAt: grid.firstDueAt + delay,
				revision: 1,
				shared: delay === 15000,
			})),
		);
		const { create, open } = fixture(mixed);
		const j = create();
		j.append(start);
		simulateAutonomy(j, { plan: mixed }, 4);
		expect(
			j.append({ type: "SKIP", index: 4, now: mixed[4].slotAt + 501 }).code,
		).toBe("SKIPPED");
		const b = open();
		const state = simulateAutonomy(b, { plan: mixed, missing: 5 }, 6);
		expect(state).toMatchObject({
			code: "MISSING",
			cursor: 6,
			inFlight: [],
			totals: {
				candles: 4,
				reads: 1,
				shared: 1,
				skipped: 1,
				ok: 4,
				missing: 1,
			},
		});
		expect(open(true).snapshot()).toEqual(b.snapshot());
	});
	it("persists 429 and remaining charges without accepting a later success", () => {
		const { create, open } = fixture();
		const j = create();
		j.append(start);
		j.append(reserve(0));
		j.append(reserve(1));
		const state = j.append({
			type: "RATE_LIMIT",
			index: 0,
			now: result(1).now,
		});
		expect(state).toMatchObject({
			status: "halted",
			code: "RATE_LIMIT",
			inFlight: [1],
			totals: { candles: 2, missing: 1 },
		});
		const b = open();
		expect(b.snapshot()).toEqual(j.snapshot());
		expect(() => b.append(result(1))).toThrow("TERMINAL");
	});
	it("rejects non-durable input atomically and persists a model veto", () => {
		const { create, open } = fixture();
		const j = create();
		j.append(start);
		const before = j.snapshot();
		for (const event of [
			{ ...start, type: "RESET" },
			{ ...start, type: "ARM" },
			{ ...reserve(0), extra: 1 },
			{ ...reserve(0), now: NaN },
			{ ...result(0), outcome: "UNKNOWN" },
		])
			expect(() => j.append(event)).toThrow("INVALID_EVENT");
		expect(j.snapshot()).toEqual(before);
		expect(j.append(reserve(1)).status).toBe("failed");
		const b = open();
		expect(b.snapshot()).toEqual(j.snapshot());
		expect(() => b.append(start)).toThrow("TERMINAL");
	});
	it.each([
		"DELETE FROM autonomy_log WHERE seq=2",
		"DELETE FROM autonomy_log WHERE seq=3",
		`UPDATE autonomy_log SET event=json_set(event,'$.now',1) WHERE seq=1`,
		`UPDATE autonomy_log SET event=' '||event WHERE seq=2`,
		`UPDATE autonomy_log SET head='bad' WHERE seq=1`,
		`UPDATE autonomy_control SET state='{}'`,
		`UPDATE autonomy_control SET head='bad'`,
		`UPDATE autonomy_control SET root='bad'`,
		`UPDATE autonomy_control SET seq=2`,
		"CREATE TABLE other(id INTEGER)",
	])("refuses corrupt evidence: %s", (text) => {
		const { create, open, file } = fixture();
		const a = create();
		a.append(start);
		a.append(reserve(0));
		a.append(result(0));
		change(file, text);
		expect(() => a.append(reserve(1))).toThrow("CONFLICT");
		a.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
	it("detects truncation even in an unused final byte", () => {
		const { file, create, open } = fixture();
		const j = create();
		j.append(start);
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => j.snapshot()).toThrow("CONFLICT");
		j.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
});
