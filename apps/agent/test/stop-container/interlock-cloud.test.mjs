import { DatabaseSync } from "node:sqlite";
import { interlockTrialEvents } from "@dodash/models";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import {
	first,
	second,
} from "../../../../models/paper-stop-restore.fixture.ts";
import { createInterlockTrial } from "./interlock-cloud.ts";

const at = Date.UTC(2026, 11, 25, 12);
let log;
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(at);
	log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	const timers = vi.getTimerCount();
	vi.useRealTimers();
	vi.restoreAllMocks();
	expect(timers).toBe(0);
});
function fixture(proof = first) {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const storage = {
		sql: {
			exec(text, ...args) {
				const stmt = db.prepare(text);
				if (stmt.columns().length) return { toArray: () => stmt.all(...args) };
				if (!db.isTransaction) throw Error("NOT_ATOMIC");
				return { rowsWritten: stmt.run(...args).changes };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN");
			try {
				const result = fn();
				db.exec("COMMIT");
				return result;
			} catch (e) {
				db.exec("ROLLBACK");
				throw e;
			}
		},
		sync: vi.fn(async () => {
			if (db.isTransaction) throw Error("INVALID_SYNC");
		}),
	};
	const trial = createInterlockTrial(storage, proof);
	const abort = new AbortController();
	const send = vi.fn(async () => new Response("decoded"));
	const receive = vi.fn(async (r) => r.text());
	const observe = () => trial.observe(send, abort.signal, receive);
	const events = (id) =>
		db
			.prepare("SELECT event FROM interlock_journal WHERE runId=? ORDER BY seq")
			.all(id)
			.map((row) => JSON.parse(row.event));
	const exits = () => db.prepare("SELECT * FROM interlock_exit").all();
	const trace = () => db.prepare("SELECT * FROM interlock_trial").get();
	async function sample() {
		const pending = observe();
		await vi.advanceTimersByTimeAsync(250);
		await pending;
	}
	return {
		db,
		storage,
		trial,
		send,
		receive,
		observe,
		abort,
		events,
		trace,
		exits,
		sample,
	};
}

describe("P2.1m V2 — durable trial", () => {
	it.each([
		[10, "NO_OVERLAP"],
		[250, "NO_OVERLAP"],
		[251, "MATCH"],
	])(
		"records headers at +%i, before decoding and independently of the SQLite join",
		async (delay, code) => {
			const { storage, trial, send, receive, observe, events, trace, exits } =
				fixture();
			await trial.prepare();
			for (const id of ["crossing", "control"])
				expect(events(id)).toEqual(interlockTrialEvents(id).slice(0, 2));
			const response = Promise.withResolvers();
			const decoded = Promise.withResolvers();
			send.mockReturnValueOnce(response.promise);
			receive.mockReturnValueOnce(decoded.promise);
			const result = observe();
			await vi.advanceTimersByTimeAsync(delay);
			response.resolve(new Response("body"));
			await vi.advanceTimersByTimeAsync(0);
			expect(receive).toHaveBeenCalledOnce();
			expect(events("crossing")).toHaveLength(delay < 250 ? 2 : 3);
			await vi.advanceTimersByTimeAsync(400);
			expect(trace()).toBeUndefined();
			expect(exits()).toHaveLength(1);
			expect(storage.sync).toHaveBeenCalledTimes(2);
			decoded.resolve("accepted");
			await expect(result).resolves.toBe("accepted");
			await expect(trial.finish(second)).resolves.toBe(code);
			expect(events("crossing")).toEqual(
				interlockTrialEvents("crossing").slice(0, 3),
			);
			expect(events("control")).toEqual(interlockTrialEvents("control"));
			const [exit] = exits();
			expect(exit).toMatchObject({ runId: "crossing", seq: 3 });
			expect(JSON.parse(exit.exit)).toMatchObject({
				productId: "SOL-USD",
				vwap: 165,
				quantity: first.positions["SOL-USD"].quantity,
			});
			const timing = {
				post: at,
				begin: at + 250,
				sync: at + 250,
				headers: at + delay,
				code,
			};
			expect(trace()).toEqual({ id: 1, ...timing });
			expect(log.mock.calls.map(([text]) => JSON.parse(text))).toEqual([
				{ event: "INTERLOCK_TIMING", ...timing },
			]);
			expect(storage.sync).toHaveBeenCalledTimes(3);
			expect(send).toHaveBeenCalledOnce();
		},
	);
	it("decodes while sync is pending and cannot treat an unflushed exit as overlap", async () => {
		const { storage, trial, send, receive, observe, trace } = fixture();
		await trial.prepare();
		const flush = Promise.withResolvers();
		const response = Promise.withResolvers();
		send.mockReturnValueOnce(response.promise);
		storage.sync.mockReturnValueOnce(flush.promise);
		const done = vi.fn();
		const pending = observe().then(done);
		await vi.advanceTimersByTimeAsync(300);
		response.resolve(new Response("decoded"));
		await vi.advanceTimersByTimeAsync(200);
		expect(receive).toHaveBeenCalledOnce();
		expect(done).not.toHaveBeenCalled();
		flush.resolve();
		await pending;
		expect(done).toHaveBeenCalledWith("decoded");
		expect(await trial.finish(second)).toBe("NO_OVERLAP");
		expect(trace()).toMatchObject({ headers: at + 300, sync: at + 500 });
	});
	it("rejects duplicate preparation, concurrent POST, premature or repeated RESULT and eviction replay", async () => {
		const { trial, storage, observe, send, sample } = fixture();
		await expect(observe()).rejects.toThrow();
		await trial.prepare();
		await expect(
			createInterlockTrial(storage, first).prepare(),
		).rejects.toThrow();
		const pending = sample();
		await expect(observe()).rejects.toThrow();
		await expect(trial.finish(second)).rejects.toThrow();
		await pending;
		await trial.finish(second);
		await expect(trial.finish(second)).rejects.toThrow();
		await expect(observe()).rejects.toThrow();
		expect(send).toHaveBeenCalledOnce();
	});
	it.each(["transport", "decode", "abort"])(
		"cancels the timer on %s failure without sending again",
		async (reason) => {
			const { trial, send, receive, observe, events, trace, abort, exits } =
				fixture();
			await trial.prepare();
			const late = Promise.withResolvers();
			if (reason === "transport") send.mockRejectedValueOnce(Error("POST"));
			if (reason === "decode") receive.mockRejectedValueOnce(Error("JSON"));
			if (reason === "abort") send.mockReturnValueOnce(late.promise);
			const pending = observe();
			if (reason === "abort") abort.abort();
			await expect(pending).rejects.toThrow();
			expect(vi.getTimerCount()).toBe(0);
			late.resolve(new Response("late"));
			await vi.advanceTimersByTimeAsync(500);
			await expect(observe()).rejects.toThrow();
			await expect(trial.finish(second)).rejects.toThrow();
			expect(send).toHaveBeenCalledOnce();
			expect(receive).toHaveBeenCalledTimes(reason === "decode" ? 1 : 0);
			expect(events("crossing")).toHaveLength(2);
			expect(exits()).toHaveLength(0);
			expect(trace()).toBeUndefined();
		},
	);
	it("checks both model tuples against the two independent restore proofs", async () => {
		for (const id of ["crossing", "control"]) {
			const [open, , , result] = interlockTrialEvents(id);
			expect(open.position).toEqual(first.positions[open.productId]);
			expect(result.position).toBe(second.positions[result.productId]);
		}
		const mismatch = fixture({
			...first,
			positions: {
				...first.positions,
				"SOL-USD": { ...first.positions["SOL-USD"], stop: 166 },
			},
		});
		await expect(mismatch.trial.prepare()).rejects.toThrow("INVALID_INTERLOCK");
		await expect(mismatch.observe()).rejects.toThrow();
		expect(mismatch.send).not.toHaveBeenCalled();
		const { trial, sample, trace, events } = fixture();
		await trial.prepare();
		await sample();
		await expect(
			trial.finish({ ...second, positions: first.positions }),
		).rejects.toThrow("INVALID_INTERLOCK");
		expect(events("control")).toHaveLength(3);
		expect(trace()).toBeUndefined();
	});
	it("rolls back crossing including its exit when the control BOOK fails", async () => {
		const { trial, observe, send, events, trace, exits, db } = fixture();
		await trial.prepare();
		db.exec(
			`CREATE TRIGGER reject_control BEFORE INSERT ON interlock_journal WHEN NEW.runId='control' AND NEW.seq=3 AND EXISTS(SELECT 1 FROM interlock_exit) BEGIN SELECT RAISE(ABORT,'ROLLBACK'); END`,
		);
		const failed = expect(observe()).rejects.toThrow("ROLLBACK");
		await vi.advanceTimersByTimeAsync(250);
		await failed;
		await expect(observe()).rejects.toThrow();
		expect(send).toHaveBeenCalledOnce();
		expect(events("crossing")).toHaveLength(2);
		expect(events("control")).toHaveLength(2);
		expect(exits()).toHaveLength(0);
		expect(trace()).toBeUndefined();
	});
	it("rolls back the control RESULT when writing the diagnostic fails", async () => {
		const { trial, sample, trace, exits, events, db } = fixture();
		await trial.prepare();
		await sample();
		db.exec(
			`CREATE TRIGGER reject_trial BEFORE INSERT ON interlock_trial BEGIN SELECT RAISE(ABORT,'ROLLBACK'); END`,
		);
		await expect(trial.finish(second)).rejects.toThrow("ROLLBACK");
		expect(events("control")).toHaveLength(3);
		expect(exits()).toHaveLength(1);
		expect(trace()).toBeUndefined();
		expect(log).not.toHaveBeenCalled();
	});
	it.each([
		`UPDATE interlock_journal SET event='null' WHERE runId='crossing' AND seq=3`,
		`UPDATE interlock_journal SET state='{}' WHERE runId='control' AND seq=1`,
		`DELETE FROM interlock_journal WHERE runId='control' AND seq=2`,
		`DELETE FROM interlock_exit`,
		`UPDATE interlock_exit SET exit='{}'`,
	])("refuses SQL corruption: %s", async (sql) => {
		const { trial, sample, trace, db } = fixture();
		await trial.prepare();
		await sample();
		db.exec(sql);
		await expect(trial.finish(second)).rejects.toThrow("INVALID_INTERLOCK");
		expect(trace()).toBeUndefined();
		expect(log).not.toHaveBeenCalled();
	});
	it.each(["prepare", "book", "finish"])(
		"never acknowledges a failed %s sync or sends again",
		async (phase) => {
			const { trial, storage, send, observe, sample } = fixture();
			if (phase !== "prepare") await trial.prepare();
			if (phase === "finish") await sample();
			storage.sync.mockRejectedValueOnce(Error("SYNC"));
			if (phase === "book") {
				const failed = expect(observe()).rejects.toThrow("SYNC");
				await vi.advanceTimersByTimeAsync(250);
				await failed;
			} else
				await expect(
					phase === "prepare" ? trial.prepare() : trial.finish(second),
				).rejects.toThrow("SYNC");
			await expect(observe()).rejects.toThrow();
			await expect(trial.finish(second)).rejects.toThrow();
			expect(send).toHaveBeenCalledTimes(phase === "prepare" ? 0 : 1);
			expect(log).not.toHaveBeenCalled();
		},
	);
	it("does not send with a pre-aborted signal", async () => {
		const { trial, send, observe, abort } = fixture();
		await trial.prepare();
		abort.abort();
		await expect(observe()).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
	});
});
