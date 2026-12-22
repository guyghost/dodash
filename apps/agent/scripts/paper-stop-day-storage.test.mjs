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
import { ABC_PROTOCOL, STOP_DAY as grid } from "@dodash/models";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createDayJournal, openDayJournal } from "./paper-stop-day-storage.mjs";

const runId = grid.localId;
const start = { type: "SIMULATE", runId, now: grid.startAt - 1, revision: 0 };
function tick(revision = 1) {
	return {
		type: "TICK",
		runId,
		revision,
		now: grid.firstDueAt + (revision - 1) * grid.intervalMs,
	};
}
function commit(revision = 1) {
	const closeAt = grid.startAt + revision * grid.intervalMs;
	return {
		type: "COMMIT",
		revision,
		closeAt,
		publishedAt: closeAt + grid.publicationDelayMs,
		decisions: 4,
		reads: revision === 1 ? 0 : 12,
		shared: revision === 1 ? 0 : 4,
	};
}
// Checkpoint envelope only. Economic decisions are checked by the full-day rehearsal.
function step(revision = 1) {
	const { closeAt } = commit(revision);
	const common = {
		version: 1,
		arm: "C",
		configHash: ABC_PROTOCOL.arms.C.configHash,
		revision,
		closeAt,
	};
	const map = (fn) =>
		Object.fromEntries(grid.products.map((id) => [id, fn(id)]));
	return {
		book: {
			...common,
			pockets: map((productId) => ({ ...common, productId })),
			equity: map(() => 10000),
			exposure: map(() => 0),
			candles: map(() =>
				Array.from({ length: grid.warmup }, (_, j) => ({
					start: closeAt - (grid.warmup - j) * grid.intervalMs,
					close: 100,
				})),
			),
		},
		decisions: grid.products.map((productId) => ({ productId, closeAt })),
		operations: [],
		omissions: [],
	};
}
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "stop-day-"));
	const file = join(dir, "day.sqlite");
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
		dir,
		file,
		create: () => keep(createDayJournal(file)),
		open: (readOnly = false) => keep(openDayJournal(file, readOnly)),
	};
}
function sql(file, text) {
	const db = new DatabaseSync(file);
	try {
		db.exec(text);
	} finally {
		db.close();
	}
}

describe("P2.1e V2 — durable synthetic C checkpoints", () => {
	it("never overwrites, follows links or creates a journal when reopening", () => {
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
		expect(() => openDayJournal(`${file}.link`)).toThrow();
		expect(readFileSync(file)).toEqual(bytes);
	});
	it("links every event and book, resumes at the next revision, and detaches mutable inputs and snapshots", () => {
		const { create, open } = fixture();
		let j = create();
		let head = null,
			seq = 0;
		function append(event, book = null) {
			const state = j.append(event, book);
			head = createHash("sha256")
				.update(JSON.stringify([head, ++seq, event, book, state]))
				.digest("hex");
			expect(j.snapshot().head).toBe(head);
			return state;
		}
		append(start);
		append(tick());
		const first = step();
		const state = append(commit(), first);
		first.book.revision = 7;
		state.totals.decisions = 40;
		j.snapshot().steps.length = 0;
		expect(j.snapshot().steps).toEqual([step()]);
		j.close();
		j = open();
		expect(j.snapshot().state).toMatchObject({
			status: "waiting",
			cursor: 1,
			totals: { decisions: 4 },
		});
		append(tick(2));
		append(commit(2), step(2));
		expect(open(true).snapshot()).toEqual({
			head,
			state: j.snapshot().state,
			steps: [step(), step(2)],
		});
	});
	it("restores all 288 checkpoint envelopes in sequence and never reuses an ended journal", () => {
		const { create, open } = fixture();
		const j = create();
		j.append(start);
		for (let revision = 1; revision <= grid.count; revision++) {
			j.append(tick(revision));
			j.append(commit(revision), step(revision));
		}
		const { head } = j.snapshot();
		j.close();
		const b = open();
		const restored = b.snapshot();
		expect(restored.head).toBe(head);
		expect(restored.state).toMatchObject({
			status: "ended",
			cursor: 288,
			totals: {
				candleRows: 3100,
				candlePosts: 1152,
				decisions: 1152,
				reads: 287 * 12,
				shared: 287 * 4,
			},
		});
		expect(restored.steps.map((s) => s.book.revision)).toEqual(
			Array.from({ length: 288 }, (_, i) => i + 1),
		);
		expect(restored.steps.at(-1).book.closeAt).toBe(grid.endAt);
		expect(() => b.append(start)).toThrow("TERMINAL");
	}, 15000);
	it("keeps read-only pending evidence byte-identical; a writer records LOST once, vetoing the original writer", () => {
		const { dir, file, create, open } = fixture();
		const a = create();
		a.append(start);
		a.append(tick());
		const before = readFileSync(file);
		const reader = open(true);
		expect(reader.snapshot()).toEqual(a.snapshot());
		expect(reader.append).toBeUndefined();
		reader.close();
		expect(readFileSync(file)).toEqual(before);
		expect(readdirSync(dir)).toEqual(["day.sqlite"]);
		const b = open();
		const snap = b.snapshot();
		expect(snap).toMatchObject({
			steps: [],
			state: {
				status: "halted",
				code: "LOST",
				cursor: 0,
				totals: { candlePosts: 4, decisions: 0 },
			},
		});
		expect(() => a.append(commit(), step())).toThrow("CONFLICT");
		expect(() => a.snapshot()).toThrow("CONFLICT");
		expect(() => b.append(commit(), step())).toThrow("TERMINAL");
		expect(open().snapshot()).toEqual(snap);
	});
	it.each([
		["STOP", "STOPPED"],
		["RATE_LIMIT", "RATE_LIMIT"],
		["late", "LAG_LIMIT"],
		["budget", "INVALID_BUDGET"],
	])(
		"persists %s without accepting an uncommitted book or a restart",
		(type, code) => {
			const { create, open } = fixture();
			const j = create();
			j.append(start);
			j.append(tick());
			if (type === "late")
				j.append({ ...commit(), publishedAt: tick(2).now }, step());
			else if (type === "budget") j.append({ ...commit(), reads: 1 }, step());
			else j.append({ ...tick(), type });
			const snap = j.snapshot();
			expect(snap).toMatchObject({
				steps: [],
				state: { code, cursor: 0, totals: { candlePosts: 4, decisions: 0 } },
			});
			j.close();
			const b = open();
			expect(b.snapshot()).toEqual(snap);
			expect(() => b.append(start)).toThrow("TERMINAL");
			expect(() => b.append({ type: "RESET" })).toThrow();
		},
	);
	it("rejects invalid envelopes, wrong clocks and mixed arms without publishing a partial checkpoint", () => {
		const { create } = fixture();
		const j = create();
		for (const e of [
			{ type: "ARM" },
			{ type: "RESET" },
			{ ...start, now: NaN },
			{ ...start, extra: true },
		])
			expect(() => j.append(e)).toThrow();
		j.append(start);
		expect(() => j.append(tick(), step())).toThrow();
		j.append(tick());
		const before = j.snapshot();
		for (const mutate of [
			(s) => {
				s.book.arm = "B";
			},
			(s) => {
				s.decisions.pop();
			},
			(s) => {
				s.book.closeAt++;
			},
			(s) => {
				s.book.pockets["SOL-USD"].revision++;
			},
			(s) => {
				s.book.candles["BTC-USD"][7].start++;
			},
			(s) => {
				s.operations.push(undefined);
			},
		]) {
			const s = step();
			mutate(s);
			expect(() => j.append(commit(), s)).toThrow();
		}
		expect(() => j.append(commit())).toThrow();
		expect(() => j.append(commit(), step(2))).toThrow();
		expect(j.snapshot()).toEqual(before);
		expect(j.append(commit(), step()).cursor).toBe(1);
	});
	it("rolls back both checkpoint and tip after a fault and retires the advanced actor", () => {
		const { create, open } = fixture();
		const j = create();
		j.append(start);
		j.append(tick());
		const snap = j.snapshot();
		const exec = DatabaseSync.prototype.exec;
		const fault = vi
			.spyOn(DatabaseSync.prototype, "exec")
			.mockImplementation(function (text) {
				if (text === "COMMIT") throw Error("INJECTED");
				return exec.call(this, text);
			});
		try {
			expect(() => j.append(commit(), step())).toThrow("INJECTED");
		} finally {
			fault.mockRestore();
		}
		expect(() => j.snapshot()).toThrow("CLOSED");
		expect(open(true).snapshot()).toEqual(snap);
		expect(open().snapshot().state.code).toBe("LOST");
	});
	it.each([
		"DELETE FROM day_log WHERE seq=2",
		"DELETE FROM day_log WHERE seq=3",
		`UPDATE day_log SET step=json_set(step,'$.book.equity."BTC-USD"',1) WHERE seq=3`,
		`UPDATE day_log SET step=NULL WHERE seq=3`,
		`UPDATE day_log SET step='null' WHERE seq=1`,
		`UPDATE day_log SET event=json_set(event,'$.now',1) WHERE seq=1`,
		`UPDATE day_log SET head='bad' WHERE seq=1`,
		`UPDATE day_control SET state='{}'`,
		`UPDATE day_control SET seq=2`,
		`UPDATE day_control SET head='bad'`,
		"CREATE TABLE foreign_log(id INTEGER)",
	])("rejects modified or incomplete SQLite evidence: %s", (text) => {
		const { create, open, file } = fixture();
		const j = create();
		j.append(start);
		j.append(tick());
		j.append(commit(), step());
		sql(file, text);
		expect(() => j.append(tick(2))).toThrow("CONFLICT");
		j.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
	it("detects even a single missing byte on the final SQLite page", () => {
		const { create, open, file } = fixture();
		const j = create();
		j.append(start);
		truncateSync(file, readFileSync(file).length - 1);
		expect(() => j.snapshot()).toThrow("CONFLICT");
		j.close();
		expect(() => open(true)).toThrow();
		expect(() => open()).toThrow();
	});
});
