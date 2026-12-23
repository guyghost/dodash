import { DatabaseSync } from "node:sqlite";
import { initialContainerProbe, resolveContainerProbe } from "@dodash/models";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import handler, { ContainerProbe } from "./worker.ts";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));
const at = Date.UTC(2026, 11, 23, 12, 1);
const flat = {
	"BTC-USD": null,
	"ETH-USD": null,
	"SOL-USD": null,
	"XRP-USD": null,
};
const proof = {
	scenario: "P2.1j",
	node: "v22.23.3",
	platform: "linux",
	arch: "x64",
	steps: [
		{
			revision: 12,
			positions: {
				...flat,
				"SOL-USD": {
					side: "LONG",
					quantity: 5.183766069736804,
					enteredAt: at - 60000,
					stop: 165.1895926307038,
				},
			},
			fingerprint:
				"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
			elapsedMs: 4500,
		},
		{
			revision: 13,
			positions: flat,
			fingerprint:
				"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
			elapsedMs: 422,
		},
	],
};
let log;
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(at);
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw Error("NETWORK_FORBIDDEN");
		}),
	);
	log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	expect(fetch).not.toHaveBeenCalled();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
function fixture() {
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const read = () =>
		JSON.parse(
			db.prepare("SELECT control FROM probe WHERE id=1").get().control,
		);
	const storage = {
		sql: {
			exec(text, ...args) {
				const statement = db.prepare(text);
				if (text.startsWith("SELECT"))
					return { toArray: () => statement.all(...args) };
				return { rowsWritten: statement.run(...args).changes };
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
	};
	const port = {
		fetch: vi.fn(async (url) =>
			url.endsWith("/health") ? new Response("ok") : Response.json(proof),
		),
	};
	const container = {
		running: false,
		start: vi.fn(),
		destroy: vi.fn(async () => {}),
		setInactivityTimeout: vi.fn(async () => {}),
		getTcpPort: vi.fn(() => port),
	};
	const ctx = { id: { equals: (id) => id === "P2.1j-v1" }, container, storage };
	const ns = { idFromName: vi.fn((name) => name), get: vi.fn(() => instance) };
	const env = { PROBE: ns, PROBE_AT: String(at) };
	let instance = new ContainerProbe(ctx, env);
	const controller = { scheduledTime: at, noRetry: vi.fn() };
	const schedule = () => handler.scheduled(controller, env);
	const restart = () => {
		instance = new ContainerProbe(ctx, env);
	};
	return {
		db,
		read,
		storage,
		port,
		container,
		ctx,
		env,
		ns,
		instance,
		controller,
		schedule,
		restart,
	};
}
const last = () => JSON.parse(log.mock.lastCall[0]);

describe("P2.1j V2 — private, one-shot synthetic probe", () => {
	it("refuses HTTP on both handlers without opening storage or dispatching", async () => {
		const { instance, ns, db, container } = fixture();
		expect((await handler.fetch()).status).toBe(403);
		expect((await instance.fetch()).status).toBe(403);
		expect(ns.get).not.toHaveBeenCalled();
		expect(container.start).not.toHaveBeenCalled();
		expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
	});
	it("V5 traces a rejected tick without RPC and orders start, readiness and verdict", async () => {
		const { controller, schedule, ns } = fixture();
		controller.scheduledTime = at + 123;
		await schedule();
		expect(last()).toEqual({
			event: "TICK",
			scheduledTime: at + 123,
			now: at,
			code: "OUTSIDE_WINDOW",
		});
		expect(ns.get).not.toHaveBeenCalled();
		log.mockClear();
		vi.setSystemTime(at + 124);
		await schedule();
		const traces = log.mock.calls.map(([text]) => JSON.parse(text));
		expect(traces.map((t) => t.event)).toEqual([
			"TICK",
			"START_REQUESTED",
			"READY",
			"P2.1j",
		]);
		expect(traces[0].code).toBe("ADMIT");
		expect(last().code).toBe("MATCH");
	});
	it("requires an exact configured UTC minute, matching cron tick, matching id and current minute", async () => {
		const { env, ctx, instance, controller, schedule, ns, container } =
			fixture();
		for (const value of [
			undefined,
			"",
			`0${at}`,
			String(at - 60000),
			String(at + 1),
		]) {
			env.PROBE_AT = value;
			await schedule();
		}
		controller.scheduledTime = at + 1;
		vi.setSystemTime(at + 1);
		await schedule();
		controller.scheduledTime = at;
		env.PROBE_AT = String(at);
		for (const now of [at - 1, at + 60000]) {
			vi.setSystemTime(now);
			await schedule();
			await instance.probe(at);
		}
		expect(ns.get).not.toHaveBeenCalled();
		expect(controller.noRetry).toHaveBeenCalled();
		vi.setSystemTime(at);
		ctx.id.equals = () => false;
		await schedule();
		expect(last().code).toBe("NOT_AUTHORIZED");
		expect(container.start).not.toHaveBeenCalled();
	});
	it("flushes the reservation before starting, records proof and refuses a second probe after restart", async () => {
		const { schedule, restart, container, read, storage, port, ns } = fixture();
		const gate = Promise.withResolvers();
		storage.sync.mockReturnValueOnce(gate.promise);
		const first = schedule();
		expect(read()).toMatchObject({ status: "running", code: "RESERVED" });
		expect(container.start).not.toHaveBeenCalled();
		await schedule();
		expect(last().code).toBe("IN_PROGRESS");
		gate.resolve();
		await first;
		expect(ns.get).toHaveBeenCalledWith("P2.1j-v1");
		expect(container.start).toHaveBeenCalledWith({ enableInternet: false });
		expect(container.getTcpPort).toHaveBeenCalledWith(8080);
		expect(container.setInactivityTimeout.mock.calls[0][0]).toBeLessThanOrEqual(
			300000,
		);
		expect(
			port.fetch.mock.calls.map(([url, options]) => [
				url,
				options.method,
				options.redirect,
				options.body,
			]),
		).toEqual([
			["http://localhost:8080/health", "GET", "error", undefined],
			["http://localhost:8080/probe", "POST", "error", undefined],
		]);
		expect(read()).toMatchObject({ status: "ended", code: "MATCH", proof });
		expect(last()).toMatchObject({ ...read(), stopped: true });
		restart();
		await schedule();
		expect(last().code).toBe("ALREADY_USED");
		expect(container.start).toHaveBeenCalledOnce();
		expect(container.destroy).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
	it("recovers uncertain durable admission as LOST, never POSTs again", async () => {
		const { db, schedule, restart, read, container } = fixture();
		const pending = resolveContainerProbe(initialContainerProbe(), {
			type: "PROBE",
			now: at,
		});
		db.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY,control TEXT)");
		db.prepare("INSERT INTO probe VALUES(1,?)").run(JSON.stringify(pending));
		restart();
		await schedule();
		expect(read()).toMatchObject({ status: "halted", code: "LOST" });
		expect(last()).toMatchObject({ ...read(), stopped: true });
		expect(container.start).not.toHaveBeenCalled();
		expect(container.destroy).toHaveBeenCalledOnce();
	});
	it("retries only connection readiness, never an uncertain POST, and never logs exception text", async () => {
		const { schedule, port, container, read } = fixture();
		port.fetch
			.mockRejectedValueOnce(Error("not listening"))
			.mockResolvedValueOnce(new Response("ok"))
			.mockRejectedValueOnce(Error("sensitive-detail"));
		const job = schedule();
		await vi.advanceTimersByTimeAsync(1000);
		await job;
		expect(port.fetch.mock.calls.map(([, o]) => o.method)).toEqual([
			"GET",
			"GET",
			"POST",
		]);
		expect(read()).toMatchObject({ status: "failed", proof: null });
		expect(container.destroy).toHaveBeenCalledOnce();
		expect(last()).toMatchObject({ ...read(), stopped: true });
		expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-detail");
	});
	it.each([200, 302, 503])(
		"stops without POST when the health response is invalid (%i)",
		async (status) => {
			const { port, schedule, container, read } = fixture();
			port.fetch.mockResolvedValueOnce(
				new Response("sensitive-detail", { status }),
			);
			await schedule();
			expect(port.fetch).toHaveBeenCalledOnce();
			expect(container.destroy).toHaveBeenCalledOnce();
			expect(read()).toMatchObject({
				status: "failed",
				code: "FAIL",
				proof: null,
			});
			expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-detail");
		},
	);
	it("refuses startup when the reservation flush crosses the minute boundary", async () => {
		const { storage, schedule, container, read } = fixture();
		vi.setSystemTime(at + 59999);
		storage.sync.mockImplementationOnce(async () =>
			vi.setSystemTime(at + 60000),
		);
		await schedule();
		expect(container.start).not.toHaveBeenCalled();
		expect(read().status).toBe("failed");
	});
	it("keeps normalized divergent evidence, never upgrades a failed verdict", async () => {
		const { port, schedule, read, restart } = fixture();
		const other = structuredClone(proof);
		other.steps[1].fingerprint = "a".repeat(64);
		port.fetch
			.mockResolvedValueOnce(new Response("ok"))
			.mockResolvedValueOnce(Response.json(other));
		await schedule();
		expect(read()).toMatchObject({
			status: "failed",
			code: "DIVERGENT",
			proof: other,
		});
		expect(last()).toMatchObject(read());
		restart();
		await schedule();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
	it("does not persist or log unexpected payloads", async () => {
		const { port, schedule, read } = fixture();
		port.fetch
			.mockResolvedValueOnce(new Response("ok"))
			.mockResolvedValueOnce(
				Response.json({ ...proof, debug: "sensitive-detail" }),
			);
		await schedule();
		expect(read()).toMatchObject({ code: "INVALID_PROOF", proof: null });
		expect(last()).toMatchObject(read());
		expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-detail");
	});
	it("bounds unresponsive requests and shutdown even if the mock ignores abort", async () => {
		const { port, schedule, container, read } = fixture();
		const pending = Promise.withResolvers();
		port.fetch.mockReturnValueOnce(pending.promise);
		container.destroy.mockReturnValueOnce(new Promise(() => {}));
		const job = schedule();
		await vi.advanceTimersByTimeAsync(299999);
		await job;
		expect(read().status).toBe("failed");
		expect(last().stopped).toBe(false);
		expect(port.fetch.mock.calls[0][1].signal.aborted).toBe(true);
		pending.resolve(new Response("ok"));
		await vi.advanceTimersByTimeAsync(10000);
		expect(port.fetch).toHaveBeenCalledOnce();
		expect(container.destroy).toHaveBeenCalledOnce();
	});
	it("never starts if the reservation cannot be flushed", async () => {
		const { schedule, storage, container, read } = fixture();
		storage.sync.mockRejectedValueOnce(Error("sensitive-detail"));
		await schedule();
		expect(container.start).not.toHaveBeenCalled();
		expect(read().status).toBe("failed");
		expect(last()).toMatchObject(read());
	});
	it("logs a bounded failure on RPC loss, without exposing error text", async () => {
		const { ns, schedule } = fixture();
		ns.get.mockImplementation(() => {
			throw Error("sensitive-detail");
		});
		await schedule();
		expect(last()).toEqual({
			event: "P2.1j",
			status: "failed",
			code: "PROBE_ERROR",
			proof: null,
		});
	});
});
