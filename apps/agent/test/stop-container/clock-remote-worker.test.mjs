import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createClockCloudStore } from "./clock-cloud-store.mjs";
import {
	clockRemoteControl,
	readClockRemoteControl,
} from "./clock-remote-control.mjs";
import handler, { ContainerProbe } from "./clock-remote-worker.mjs";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));
// Only the already-qualified P2.1x economic journal is simulated here. Keep
// the sequential driver, lifecycle transport, control model and SQL real.
vi.mock("./clock-cloud-store.mjs", () => ({ createClockCloudStore: vi.fn() }));
const minute = Date.UTC(2026, 11, 27, 17, 45);
const runtime = {
	bootId: "7d626d84-2c77-48ac-b1b4-018804198300",
	node: "22.23.3",
	platform: "linux",
	arch: "x64",
};
const sealed = {
	status: "sealed",
	code: "SEALED",
	session: "P2.1x-v1",
	mode: "WALL",
	bootId: runtime.bootId,
	seq: 250,
	digest: "b".repeat(64),
	ack: null,
	saleSeq: 246,
};
let log;
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(minute);
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw Error("NETWORK_FORBIDDEN");
		}),
	);
	log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	const calls = fetch.mock.calls.length,
		logged = JSON.stringify(log.mock.calls);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	expect(calls).toBe(0);
	expect(logged).not.toContain("private-details");
});
function fixture({ fault, when = 0 } = {}) {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	let alarm = null,
		seq = 0;
	const storage = {
		sql: {
			exec(q, ...args) {
				const stmt = db.prepare(q);
				if (stmt.columns().length) return { toArray: () => stmt.all(...args) };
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
		sync: vi.fn(async () => {}),
		setAlarm: vi.fn(async (at) => {
			alarm = at;
		}),
		getAlarm: vi.fn(async () => alarm),
		deleteAlarm: vi.fn(async () => {
			alarm = null;
		}),
	};
	const control = clockRemoteControl(storage);
	const rows = () =>
		db
			.prepare("SELECT seq,event,state FROM clock_remote_control ORDER BY seq")
			.all();
	const http = vi.fn(async (url) => {
		if (url.endsWith("/health")) return Response.json(runtime);
		if (fault === "drop" && seq === when) throw Error("private-details");
		seq++;
		return Response.json({ kind: seq === 250 ? "SEAL" : "RELAY", seq });
	});
	const container = {
		running: false,
		start: vi.fn(() => {
			container.running = true;
		}),
		destroy: vi.fn(async () => {
			if (fault !== "destroy") container.running = false;
		}),
		setInactivityTimeout: vi.fn(),
		getTcpPort: vi.fn(() => ({ fetch: http })),
	};
	const ctx = { id: { equals: (id) => id === "P2.1y-v1" }, container, storage };
	const env = {
		PROBE_AT: String(minute),
		PROBE_IMAGE: `sha256:${"a".repeat(64)}`,
		VERSION: { id: "740077a2-18e9-4ac4-b0f2-d9d2d49b252f" },
		PROBE: { idFromName: vi.fn((x) => x), get: vi.fn(() => worker) },
	};
	const fresh = () => new ContainerProbe(ctx, env),
		worker = fresh();
	const controller = { scheduledTime: minute, noRetry: vi.fn() };
	const schedule = () => handler.scheduled(controller, env);
	const accept = vi.fn();
	createClockCloudStore.mockImplementation((s) => {
		accept.mockImplementation(async (f) => {
			if (fault === "expire" && when === f.seq)
				vi.setSystemTime(minute + 810000);
			await s.sync();
			return {
				session: "P2.1x-v1",
				bootId: runtime.bootId,
				seq: f.seq,
				digest: "c".repeat(64),
			};
		});
		return {
			reserve: () => s.sync(),
			ready: () => s.sync(),
			accept,
			async seal() {
				await s.sync();
				return sealed;
			},
			stopped: () => s.sync(),
			read: vi.fn(() => ({
				...sealed,
				status: "ended",
				code: "MATCH",
				digest: fault === "mismatch" ? "d".repeat(64) : sealed.digest,
			})),
			fail: vi.fn(async () => {}),
		};
	});
	return {
		db,
		worker,
		ctx,
		env,
		container,
		http,
		control,
		rows,
		storage,
		fresh,
		controller,
		schedule,
		accept,
	};
}
it("denies both HTTP entry points and disarmed, misconfigured, wrong or expired ticks without RPC", async () => {
	const f = fixture();
	expect(handler.fetch().status).toBe(403);
	expect(f.worker.fetch().status).toBe(403);
	f.env.PROBE_AT = undefined;
	await f.schedule();
	f.env.PROBE_AT = String(minute);
	f.controller.scheduledTime = minute - 1;
	await f.schedule();
	f.controller.scheduledTime = minute;
	f.env.PROBE_IMAGE = "latest";
	await f.schedule();
	f.env.PROBE_IMAGE = `sha256:${"a".repeat(64)}`;
	vi.setSystemTime(minute + 60000);
	await f.schedule();
	expect(f.controller.noRetry).toHaveBeenCalledTimes(4);
	expect(f.env.PROBE.get).not.toHaveBeenCalled();
	expect(await f.worker.probe(minute)).toEqual({ code: "OUTSIDE_WINDOW" });
	expect(f.rows()).toEqual([]);
});
it("binds a sole boot, seal, verified shutdown and zero alarms to RECORDED, not MATCH", async () => {
	const f = fixture();
	const sql = vi.spyOn(f.storage.sql, "exec");
	await f.schedule();
	// The 249-frame hot path only probes for a veto. Re-reading the outer
	// history is reserved for the four transitions, never each acknowledgment.
	const queries = sql.mock.calls.map(([q]) => q);
	expect(
		queries.filter((q) => q.includes("FROM clock_remote_control")).length,
	).toBeLessThan(20);
	expect(
		queries.filter((q) => q.includes("FROM clock_remote_veto")).length,
	).toBeLessThan(20 * 250);
	expect(
		createClockCloudStore.mock.results.at(-1).value.read,
	).toHaveBeenCalledTimes(1);
	expect(f.control.read()).toMatchObject({
		status: "ended",
		code: "RECORDED",
		image: f.env.PROBE_IMAGE,
		version: f.env.VERSION.id,
		bootId: runtime.bootId,
		digest: sealed.digest,
	});
	expect(f.rows().map((r) => JSON.parse(r.event).type)).toEqual([
		"TICK",
		"READY",
		"SEALED",
		"STOPPED",
	]);
	expect(f.container.start).toHaveBeenCalledTimes(1);
	expect(f.container.destroy).toHaveBeenCalledTimes(1);
	expect(f.http).toHaveBeenCalledTimes(251);
	expect(f.accept).toHaveBeenCalledTimes(249);
	expect(f.storage.setAlarm).toHaveBeenCalledWith(minute + 810000);
	expect(await f.storage.getAlarm()).toBe(null);
	expect(await f.fresh().probe(minute)).toEqual({ code: "DUPLICATE" });
	expect(f.control.vetoed()).toBe(false);
	const altered = f.rows();
	altered[3].state = altered[2].state;
	expect(() => readClockRemoteControl(altered)).toThrow("INVALID_PROOF");
});
it.each([0, 246])(
	"does not reissue a POST lost after %i durable frames",
	async (when) => {
		const f = fixture({ fault: "drop", when });
		await f.schedule();
		expect(f.accept).toHaveBeenCalledTimes(when);
		expect(f.http).toHaveBeenCalledTimes(when + 2);
		expect(f.control.read().code).toBe("UNCERTAIN");
		expect(f.container.running).toBe(false);
		expect(await f.storage.getAlarm()).toBe(null);
	},
);
it.each([
	["destroy", "SHUTDOWN_FAILED"],
	["mismatch", "MISMATCH"],
	["expire", "EXPIRED"],
])("a %s fault never qualifies as recorded", async (fault, code) => {
	const f = fixture({ fault, when: 246 });
	await f.schedule();
	expect(f.control.read().code).toBe(code);
	expect(await f.storage.getAlarm()).toBe(null);
	if (fault === "expire") expect(f.accept).toHaveBeenCalledTimes(246);
});
it("rejects concurrent delivery and never starts after the minute expires during reservation sync", async () => {
	const f = fixture();
	const gate = Promise.withResolvers();
	f.storage.sync.mockImplementationOnce(() => gate.promise);
	const job = f.worker.probe(minute);
	expect(await f.worker.probe(minute)).toEqual({ code: "DUPLICATE" });
	vi.setSystemTime(minute + 60000);
	gate.resolve();
	expect((await job).code).toBe("EXPIRED");
	expect(f.container.start).not.toHaveBeenCalled();
});
it("losing a completed RPC creates an independent veto without reissuing admission", async () => {
	const f = fixture();
	const probe = vi.fn(async (tick) => {
		await f.worker.probe(tick);
		throw Error("private-details");
	});
	f.env.PROBE.get.mockReturnValueOnce({ probe });
	await f.schedule();
	expect(probe).toHaveBeenCalledTimes(1);
	expect(f.control.read().code).toBe("RECORDED");
	expect(f.control.vetoed()).toBe(true);
	expect(f.container.start).toHaveBeenCalledTimes(1);
	expect(f.env.PROBE.get).toHaveBeenCalledTimes(2);
});
it("closes on an alarm interrupting a pending transport, without resending the request", async () => {
	const f = fixture();
	const waiting = Promise.withResolvers();
	f.http
		.mockImplementationOnce(async () => Response.json(runtime))
		.mockImplementationOnce(() => {
			waiting.resolve();
			return new Promise(() => {});
		});
	const job = f.worker.probe(minute);
	await waiting.promise;
	vi.setSystemTime(minute + 810000);
	await f.worker.alarm();
	await job;
	expect(f.control.vetoed()).toBe(true);
	expect(f.control.read().code).toBe("EXPIRED");
	expect(f.http).toHaveBeenCalledTimes(2);
	expect(f.container.running).toBe(false);
	expect(await f.storage.getAlarm()).toBe(null);
});
it("vetoes a hung RPC via a fresh stub with bounded emergency cleanup", async () => {
	const f = fixture();
	const probe = vi.fn(() => new Promise(() => {}));
	f.env.PROBE.get.mockReturnValueOnce({ probe });
	const job = f.schedule();
	await vi.advanceTimersByTimeAsync(825000);
	await job;
	expect(probe).toHaveBeenCalledTimes(1);
	expect(f.control.vetoed()).toBe(true);
	expect(f.container.start).not.toHaveBeenCalled();
	expect(f.container.destroy).toHaveBeenCalledTimes(1);
});
it("stops work when SEALED synchronization itself crosses the work deadline", async () => {
	const f = fixture();
	f.storage.sync.mockImplementation(async () => {
		if (f.rows().length === 3) vi.setSystemTime(minute + 810000);
	});
	await f.schedule();
	expect(f.control.read().code).toBe("EXPIRED");
	expect(f.container.running).toBe(false);
});
it("invalidates an otherwise recorded journal when the final sync fails", async () => {
	const f = fixture();
	let failed = false;
	f.storage.sync.mockImplementation(async () => {
		if (!failed && f.rows().length === 4) {
			failed = true;
			throw Error("private-details");
		}
	});
	await f.schedule();
	expect(f.control.vetoed()).toBe(true);
	expect(f.container.running).toBe(false);
	expect(log.mock.calls.at(-1)[0]).not.toContain("RECORDED");
});
it("loses the reservation fence on a hung sync and never launches when it eventually returns", async () => {
	const f = fixture();
	const gate = Promise.withResolvers();
	f.storage.sync.mockImplementationOnce(() => gate.promise);
	const job = f.schedule();
	await vi.advanceTimersByTimeAsync(8000);
	await job;
	gate.resolve();
	await vi.advanceTimersByTimeAsync(1);
	expect(f.container.start).not.toHaveBeenCalled();
	expect(f.control.read().code).toBe("EXPIRED");
	expect(f.control.vetoed()).toBe(true);
});
it("rejects a damaged control ledger before starting any lifecycle operation", async () => {
	const f = fixture();
	f.storage.sync.mockImplementationOnce(async () =>
		f.db.exec("UPDATE clock_remote_control SET state=state||char(0)"),
	);
	await f.schedule();
	expect(f.container.start).not.toHaveBeenCalled();
	expect(() => f.control.read()).toThrow("INVALID_PROOF");
});
it("does not claim cleanup when the independent veto is refused or lost", async () => {
	const f = fixture();
	f.env.PROBE.get
		.mockReturnValueOnce({
			probe: async () => {
				throw Error("private-details");
			},
		})
		.mockReturnValueOnce({ veto: async () => ({ code: "REFUSED" }) });
	await f.schedule();
	expect(JSON.parse(log.mock.calls.at(-1)[0]).code).toBe("SHUTDOWN_FAILED");
	expect(f.container.start).not.toHaveBeenCalled();
});
it("rejects historical object identities and ignores their alarms", async () => {
	const f = fixture();
	f.ctx.id.equals = () => false;
	expect((await f.worker.probe(minute)).code).toBe("INVALID_CONFIG");
	expect((await f.worker.veto(minute)).code).toBe("REFUSED");
	await f.worker.alarm();
	expect(f.rows()).toEqual([]);
	expect(f.container.destroy).not.toHaveBeenCalled();
	expect(f.container.start).not.toHaveBeenCalled();
});
it("a veto preceding a delayed RPC is sticky and can never boot", async () => {
	const f = fixture();
	await f.worker.veto(minute);
	expect(f.control.vetoed()).toBe(true);
	expect((await f.fresh().probe(minute)).code).toBe("DUPLICATE");
	expect(f.container.start).not.toHaveBeenCalled();
});
