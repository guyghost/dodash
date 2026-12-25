import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import handler, { ContainerProbe } from "./restore-worker.ts";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));
const at = Date.UTC(2026, 11, 23, 12, 1);
const singleton = "P2.1k-v2";
const hash = (text) => createHash("sha256").update(text).digest("hex");
const replies = {};
// Compute the actual checkpoint bytes once, not once per simulated Worker.
// Only the container's runtime labels differ on a local development machine.
beforeAll(() => {
	const root = mkdtempSync(join(tmpdir(), "stop-restore-"));
	const cwd = join(root, "image");
	try {
		execFileSync(process.execPath, [
			join(import.meta.dirname, "context.mjs"),
			cwd,
			"--restore",
		]);
		expect(readdirSync(cwd).sort()).toEqual([
			"Dockerfile",
			"engine.mjs",
			"probe.mjs",
		]);
		expect(readFileSync(join(cwd, "engine.mjs"), "utf8")).not.toMatch(
			/api\.hyperliquid\.xyz|registerHooks|sourceMappingURL/,
		);
		for (const revision of [12, 13]) {
			const text = execFileSync(
				process.execPath,
				["probe.mjs", `--${revision}`],
				{
					cwd,
					env: {},
					encoding: "utf8",
					input: replies[12]?.snapshot,
					maxBuffer: 2 * 1024 * 1024,
					timeout: 110000,
				},
			);
			const { proof, snapshot } = JSON.parse(text);
			expect(hash(snapshot)).toBe(proof.snapshotHash);
			expect(Buffer.byteLength(snapshot)).toBe(proof.snapshotBytes);
			expect(proof.snapshotBytes).toBeLessThanOrEqual(1024 * 1024);
			expect(proof).toMatchObject({
				revision,
				steps: revision === 12 ? 12 : 1,
				parent: replies[12]?.proof.snapshotHash ?? null,
			});
			expect(proof.node).toBe(process.version);
			// Simulate the pinned container environment, never the economic proof.
			replies[revision] = {
				proof: { ...proof, node: "v22.23.3", platform: "linux", arch: "x64" },
				snapshot,
			};
		}
		expect(replies[12].proof.bootId).not.toBe(replies[13].proof.bootId);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 230000);

let log;
function faults() {
	return log.mock.calls
		.map(([text]) => JSON.parse(text))
		.filter((row) => row.event === "FAULT");
}
function expectFault(revision, phase) {
	// A failure in cleanup must not replace the first failure or emit a second fault.
	expect(faults()).toEqual([
		{ event: "FAULT", revision, phase, at: expect.any(Number) },
	]);
}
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
	const calls = log.mock.calls;
	const requests = fetch.mock.calls.length;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	expect(requests).toBe(0);
	expect(JSON.stringify(calls)).not.toMatch(
		/sensitive-detail|pockets|history|candles/,
	);
});

// Only the Durable Object API is substituted: SQL, transactions, bytes and
// digests are real. Replacing the instance preserves no JavaScript state.
function fixture(source = ":memory:") {
	const db = new DatabaseSync(source);
	onTestFinished(() => db.close());
	const read = () =>
		JSON.parse(
			db.prepare("SELECT control FROM journal ORDER BY seq DESC LIMIT 1").get()
				.control,
		);
	const checkpoints = () =>
		db
			.prepare("SELECT revision,snapshot FROM checkpoint ORDER BY revision")
			.all();
	const storage = {
		sql: {
			exec(text, ...args) {
				const statement = db.prepare(text);
				if (statement.columns().length) {
					const rows = statement.all(...args);
					return {
						toArray: () => rows,
						one: () => {
							if (rows.length !== 1) throw Error("INVALID_ROW");
							return rows[0];
						},
					};
				}
				return { rowsWritten: statement.run(...args).changes };
			},
		},
		transactionSync(fn) {
			db.exec("BEGIN");
			try {
				const result = fn();
				db.exec("COMMIT");
				return result;
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
		sync: vi.fn(async () => {}),
	};
	const port = {
		fetch: vi.fn(async (url) =>
			url.endsWith("/health")
				? new Response("ok")
				: Response.json(replies[Number(url.split("/").at(-1))]),
		),
	};
	const container = {
		running: false,
		start: vi.fn(() => {
			if (container.running) throw Error("OVERLAP");
			container.running = true;
		}),
		destroy: vi.fn(async () => {
			container.running = false;
		}),
		setInactivityTimeout: vi.fn(async () => {}),
		getTcpPort: vi.fn(() => port),
	};
	const ctx = { id: { equals: (id) => id === singleton }, storage, container };
	const ns = { idFromName: vi.fn((name) => name), get: vi.fn(() => instance) };
	const env = { PROBE: ns, PROBE_AT: String(at) };
	let instance = new ContainerProbe(ctx, env);
	const restart = () => {
		instance = new ContainerProbe(ctx, env);
	};
	const controller = { scheduledTime: at, noRetry: vi.fn() };
	const schedule = () => handler.scheduled(controller, env);
	return {
		db,
		read,
		checkpoints,
		storage,
		port,
		container,
		ctx,
		env,
		ns,
		instance,
		restart,
		controller,
		schedule,
	};
}

describe("P2.1k V3: isolated container restore", () => {
	it("refuses both HTTP surfaces and rejects a disarmed schedule before opening storage", async () => {
		const { instance, db, ns, env, schedule, container, controller } =
			fixture();
		expect((await handler.fetch()).status).toBe(403);
		expect((await instance.fetch()).status).toBe(403);
		delete env.PROBE_AT;
		await schedule();
		expect(controller.noRetry).toHaveBeenCalledOnce();
		expect(ns.get).not.toHaveBeenCalled();
		expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
		expect(container.start).not.toHaveBeenCalled();
	});

	it.each(["P2.1j-v1", "P2.1k-v1"])(
		"V6: will not reuse the %s singleton or an expired admission",
		async (oldId) => {
			const { ctx, ns, schedule, container, db } = fixture();
			vi.setSystemTime(at + 60_000);
			await schedule();
			expect(ns.get).not.toHaveBeenCalled();
			vi.setSystemTime(at);
			ctx.id.equals = (id) => id === oldId;
			await schedule();
			expect(ns.get).toHaveBeenCalledWith(singleton);
			expect(container.start).not.toHaveBeenCalled();
			expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
		},
	);

	it("synchronizes both books before teardown and passes only the durable bytes to the second process", async () => {
		const { schedule, container, port, storage, db, read, checkpoints } =
			fixture();
		const flushed = [];
		storage.sync.mockImplementation(async () => {
			flushed.push([
				read().status,
				checkpoints().map((r) => r.revision),
				db.isTransaction,
			]);
		});
		await schedule();
		expect(read()).toMatchObject({
			status: "ended",
			code: "MATCH",
			revision: 13,
			first: replies[12].proof,
			second: replies[13].proof,
		});
		expect(
			db
				.prepare("SELECT control FROM journal ORDER BY seq")
				.all()
				.map((row) => JSON.parse(row.control).status),
		).toEqual([
			"computing12",
			"saved",
			"offline",
			"computing13",
			"restored",
			"ended",
		]);
		expect(faults()).toEqual([]);
		expect(flushed).toEqual([
			["computing12", [], false],
			["saved", [12], false],
			["offline", [12], false],
			["computing13", [12], false],
			["restored", [12, 13], false],
			["ended", [12, 13], false],
		]);
		for (const { revision, snapshot } of checkpoints()) {
			const { proof } = replies[revision];
			expect(hash(snapshot)).toBe(proof.snapshotHash);
			expect(hash(JSON.stringify(JSON.parse(snapshot).book))).toBe(
				proof.fingerprint,
			);
		}
		expect(container.start.mock.calls).toEqual([
			[{ enableInternet: false }],
			[{ enableInternet: false }],
		]);
		expect(container.getTcpPort.mock.calls).toEqual([[8080], [8080]]);
		expect(container.setInactivityTimeout).toHaveBeenCalledTimes(2);
		for (const [ms] of container.setInactivityTimeout.mock.calls)
			expect(ms).toBeLessThanOrEqual(300_000);
		expect(
			port.fetch.mock.calls.map(([url, { method, redirect }]) => [
				url,
				method,
				redirect,
			]),
		).toEqual([
			["http://localhost:8080/health", "GET", "error"],
			["http://localhost:8080/12", "POST", "error"],
			["http://localhost:8080/health", "GET", "error"],
			["http://localhost:8080/13", "POST", "error"],
		]);
		expect(port.fetch.mock.calls[1][1].body ?? "").toBe("");
		expect(hash(port.fetch.mock.calls[3][1].body)).toBe(
			replies[12].proof.snapshotHash,
		);
		const starts = container.start.mock.invocationCallOrder,
			ends = container.destroy.mock.invocationCallOrder,
			requests = port.fetch.mock.invocationCallOrder;
		expect(ends).toHaveLength(2);
		expect(ends[0]).toBeLessThan(starts[1]);
		for (const i of [0, 1]) {
			const post = requests[2 * i + 1];
			expect(starts[i]).toBeLessThan(post);
			expect(
				storage.sync.mock.invocationCallOrder.some(
					(sync) => sync > post && sync < ends[i],
				),
			).toBe(true);
		}
		expect(container.running).toBe(false);
	});

	it("keeps SOL LONG durably visible throughout computing13, switching to flat only after SAVE_13", async () => {
		const { port, schedule, read, checkpoints } = fixture();
		const entered = Promise.withResolvers(),
			reply = Promise.withResolvers();
		const respond = port.fetch.getMockImplementation();
		port.fetch.mockImplementation((url) => {
			if (!url.endsWith("/13")) return respond(url);
			entered.resolve();
			return reply.promise;
		});
		const job = schedule();
		await Promise.race([entered.promise, job]);
		expect(read()).toMatchObject({
			status: "computing13",
			revision: 12,
			first: { positions: { "SOL-USD": { side: "LONG" } } },
			second: null,
		});
		expect(checkpoints().map((r) => r.revision)).toEqual([12]);
		reply.resolve(Response.json(replies[13]));
		await job;
		expect(read()).toMatchObject({
			revision: 13,
			second: { positions: replies[13].proof.positions },
		});
		const traces = log.mock.calls
			.map(([text]) => JSON.parse(text))
			.filter((t) => t.event === "PROTECTION");
		expect(
			traces.map(({ revision, positions }) => [revision, positions]),
		).toEqual([
			[12, replies[12].proof.positions],
			[13, replies[13].proof.positions],
		]);
	});

	it("does not start while the initial reservation sync is pending or dispatch twice on overlapping ticks", async () => {
		const { schedule, storage, container, port, restart } = fixture();
		const gate = Promise.withResolvers();
		storage.sync.mockReturnValueOnce(gate.promise);
		const job = schedule();
		await vi.advanceTimersByTimeAsync(0);
		expect(storage.sync).toHaveBeenCalledOnce();
		await schedule();
		expect(container.start).not.toHaveBeenCalled();
		gate.resolve();
		await job;
		restart();
		await schedule();
		expect(container.start).toHaveBeenCalledTimes(2);
		expect(container.destroy).toHaveBeenCalledTimes(2);
		expect(port.fetch).toHaveBeenCalledTimes(4);
	});

	it("refuses an altered SQLite checkpoint after destruction instead of forwarding an in-memory copy", async () => {
		const { db, schedule, container, port } = fixture();
		const destroy = container.destroy.getMockImplementation();
		let changed = 0;
		container.destroy.mockImplementationOnce(async () => {
			await destroy();
			changed = db
				.prepare(
					"UPDATE checkpoint SET snapshot=replace(snapshot,'P2.1k','P2.1x') WHERE revision=12",
				)
				.run().changes;
		});
		await schedule();
		expect(changed).toBe(1);
		expect(port.fetch).toHaveBeenCalledTimes(2);
		expect(container.start).toHaveBeenCalledOnce();
	});

	it("V6: rolls back SAVE_13 and its checkpoint together if the journal append fails", async () => {
		const { db, read, checkpoints, port, schedule, container } = fixture();
		const respond = port.fetch.getMockImplementation();
		port.fetch.mockImplementation((url) => {
			if (url.endsWith("/13"))
				db.exec(
					`CREATE TRIGGER reject_restore BEFORE INSERT ON journal WHEN json_extract(NEW.control,'$.status')='restored' BEGIN SELECT RAISE(ABORT,'sensitive-detail'); END`,
				);
			return respond(url);
		});
		await schedule();
		expectFault(13, "SQL");
		expect(port.fetch).toHaveBeenCalledTimes(4);
		expect(read()).toMatchObject({
			status: "failed",
			revision: 12,
			second: null,
		});
		expect(checkpoints().map((r) => r.revision)).toEqual([12]);
		expect(container.running).toBe(false);
	});

	it("resumes a real SQLite copy at offline only; an uncertain computation is LOST without a second POST", async () => {
		const root = mkdtempSync(join(tmpdir(), "restore-checkpoint-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const first = fixture();
		const captured = new Set();
		first.storage.sync.mockImplementation(async () => {
			const { status } = first.read();
			if (
				!["offline", "computing12", "computing13"].includes(status) ||
				captured.has(status)
			)
				return;
			first.db.prepare("VACUUM INTO ?").run(join(root, status));
			captured.add(status);
		});
		await first.schedule();
		expect([...captured]).toEqual(["computing12", "offline", "computing13"]);
		for (const name of captured) {
			const cold = fixture(join(root, name));
			await cold.schedule();
			if (name === "offline") {
				expect(cold.read()).toMatchObject({ status: "ended", code: "MATCH" });
				expect(
					cold.port.fetch.mock.calls.map(([url]) => new URL(url).pathname),
				).toEqual(["/health", "/13"]);
				expect(hash(cold.port.fetch.mock.calls[1][1].body)).toBe(
					replies[12].proof.snapshotHash,
				);
			} else {
				expect(cold.read()).toMatchObject({ status: "halted", code: "LOST" });
				expect(cold.container.start).not.toHaveBeenCalled();
				expect(cold.port.fetch).not.toHaveBeenCalled();
			}
		}
	});

	it("V6: retries only GET readiness, never an uncertain POST even across a restart", async () => {
		const { schedule, restart, port, container } = fixture();
		port.fetch
			.mockRejectedValueOnce(Error("not listening"))
			.mockResolvedValueOnce(new Response("ok"))
			.mockRejectedValueOnce(Error("sensitive-detail"));
		const job = schedule();
		await vi.advanceTimersByTimeAsync(2000);
		await job;
		expectFault(12, "POST");
		restart();
		await schedule();
		expect(port.fetch.mock.calls.map(([, o]) => o.method)).toEqual([
			"GET",
			"GET",
			"POST",
		]);
		expect(container.destroy).toHaveBeenCalledOnce();
	});

	it("aborts a stalled readiness check and discards a late GET without posting", async () => {
		const { port, schedule, container, read } = fixture();
		const stalled = Promise.withResolvers();
		port.fetch.mockReturnValueOnce(stalled.promise);
		const job = schedule();
		await vi.advanceTimersByTimeAsync(300_000);
		await job;
		expect(port.fetch.mock.calls[0][1].signal.aborted).toBe(true);
		expect(read().status).toBe("failed");
		stalled.resolve(new Response("ok"));
		await vi.advanceTimersByTimeAsync(5000);
		expect(port.fetch).toHaveBeenCalledOnce();
		expect(container.running).toBe(false);
	});

	it.each(["sync failure", "stale tick"])(
		"keeps both processes offline on initial %s",
		async (failure) => {
			const { storage, schedule, container, port, restart } = fixture();
			storage.sync.mockImplementationOnce(async () => {
				if (failure === "sync failure") throw Error("sensitive-detail");
				vi.setSystemTime(at + 60_000);
			});
			await schedule();
			restart();
			await schedule();
			expect(container.start).not.toHaveBeenCalled();
			expect(port.fetch).not.toHaveBeenCalled();
		},
	);

	const limit = 2 * 1024 * 1024;
	it.each([
		[
			"HTTP",
			"redirect",
			() => new Response("sensitive-detail", { status: 302 }),
		],
		[
			"HTTP",
			"rejected second request",
			() => new Response("sensitive-detail", { status: 409 }),
		],
		[
			"ENGINE",
			"engine failure",
			() => new Response("sensitive-detail", { status: 500 }),
		],
		[
			"BODY",
			"read error",
			() =>
				new Response(
					new ReadableStream({
						pull(controller) {
							controller.error(Error("sensitive-detail"));
						},
					}),
				),
		],
		[
			"BODY",
			"truncated despite parseable JSON",
			(reply) =>
				new Response(JSON.stringify(reply), {
					headers: {
						"content-length": String(
							Buffer.byteLength(JSON.stringify(reply)) + 1,
						),
					},
				}),
		],
		[
			"OVERSIZE",
			"advertised length",
			() =>
				new Response("sensitive-detail", {
					headers: { "content-length": String(limit + 1) },
				}),
		],
		[
			"OVERSIZE",
			"cumulative bytes",
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new Uint8Array(limit));
							controller.enqueue(new Uint8Array(1));
							controller.close();
						},
					}),
				),
		],
		["JSON", "invalid JSON", () => new Response('{"sensitive-detail":')],
		[
			"JSON",
			"invalid UTF-8 inside a quoted string",
			() => new Response(Uint8Array.of(34, 255, 34)),
		],
		[
			"ENVELOPE",
			"unexpected field",
			(reply) => Response.json({ ...reply, debug: "sensitive-detail" }),
		],
		[
			"SIZE",
			"snapshot exceeds 1 MiB",
			(reply) =>
				Response.json({ ...reply, snapshot: "a".repeat(1024 * 1024 + 1) }),
		],
		[
			"SIZE",
			"wrong length",
			(reply) => Response.json({ ...reply, snapshot: reply.snapshot.slice(1) }),
		],
		[
			"HASH",
			"modified bytes",
			(reply) =>
				Response.json({
					...reply,
					snapshot: reply.snapshot.replace("P2.1k", "P2.1x"),
				}),
		],
		[
			"PROOF",
			"wrong fingerprint",
			(reply) =>
				Response.json({
					...reply,
					proof: { ...reply.proof, fingerprint: "a".repeat(64) },
				}),
		],
	])("V6: %s on %s; no retry or checkpoint", async (phase, _name, respond) => {
		const { schedule, restart, port, container, read, checkpoints } = fixture();
		port.fetch
			.mockResolvedValueOnce(new Response("ok"))
			.mockResolvedValueOnce(respond(replies[12]));
		await schedule();
		expect(read().status).toBe("failed");
		expect(checkpoints()).toHaveLength(0);
		restart();
		await schedule();
		expectFault(12, phase);
		expect(container.start).toHaveBeenCalledOnce();
		expect(container.destroy).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});

	it("V6: accepts exactly 2 MiB of envelope bytes with matching content length", async () => {
		const { schedule, port, read } = fixture();
		const body = JSON.stringify(replies[12]).padEnd(limit);
		port.fetch
			.mockResolvedValueOnce(new Response("ok"))
			.mockResolvedValueOnce(
				new Response(body, { headers: { "content-length": String(limit) } }),
			);
		await schedule();
		expect(read().code).toBe("MATCH");
		expect(faults()).toEqual([]);
	});

	it("V6: the original POST fault survives a second failure during cleanup of revision 13", async () => {
		const { port, schedule, container, read, checkpoints, restart } = fixture();
		const respond = port.fetch.getMockImplementation();
		port.fetch.mockImplementation(async (url) => {
			if (!url.endsWith("/13")) return respond(url);
			container.destroy.mockRejectedValueOnce(
				Error("sensitive-detail: cleanup"),
			);
			throw Error("sensitive-detail: disconnect");
		});
		await schedule();
		expect(read()).toMatchObject({ status: "failed", revision: 12 });
		expect(checkpoints().map((r) => r.revision)).toEqual([12]);
		restart();
		await schedule();
		expectFault(13, "POST");
		expect(port.fetch).toHaveBeenCalledTimes(4);
		expect(container.destroy).toHaveBeenCalledTimes(2);
	});

	it.each(["saved", "computing13", "restored"])(
		"V6: does not proceed on a failed %s synchronization",
		async (fault) => {
			const { storage, schedule, container, read, port, restart } = fixture();
			let failed = false;
			storage.sync.mockImplementation(async () => {
				if (read().status === fault && !failed) {
					failed = true;
					throw Error("sensitive-detail");
				}
			});
			await schedule();
			expectFault(fault === "saved" ? 12 : 13, "SYNC");
			expect(failed).toBe(true);
			expect(read().status).toBe("failed");
			restart();
			await schedule();
			const count = fault === "restored" ? 2 : 1;
			expect(container.start).toHaveBeenCalledTimes(count);
			expect(port.fetch).toHaveBeenCalledTimes(count * 2);
			expect(container.running).toBe(false);
		},
	);

	it("V6: never starts another process when the first shutdown could not be confirmed", async () => {
		const { container, schedule, restart, port } = fixture();
		container.destroy.mockRejectedValueOnce(Error("sensitive-detail"));
		await schedule();
		expectFault(12, "DESTROY");
		restart();
		await schedule();
		expect(container.start).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
});

function alarmFixture(tick, id, mode, source) {
	const due = tick + 120_000;
	vi.setSystemTime(tick);
	const f = fixture(source);
	f.controller.scheduledTime = tick;
	f.ctx.id.equals = (name) => name === id;
	Object.assign(f.env, { PROBE_WAKE: mode, PROBE_AT: String(tick) });
	let alarm = null;
	const storage = Object.assign(f.storage, {
		setAlarm: vi.fn(async (time) => {
			alarm = Number(time);
		}),
		getAlarm: vi.fn(async () => alarm),
		deleteAlarm: vi.fn(async () => {
			alarm = null;
		}),
	});
	f.restart();
	// Every delivery runs in a fresh object. Only storage survives eviction.
	async function deliver(now = due, info = {}) {
		vi.setSystemTime(now);
		const event = {
			scheduledTime: due,
			retryCount: 0,
			isRetry: false,
			...info,
		};
		if (event.scheduledTime === alarm) alarm = null;
		await new ContainerProbe(f.ctx, f.env).alarm(event);
	}
	const events = () =>
		f.db
			.prepare("SELECT event FROM journal ORDER BY seq")
			.all()
			.map((row) => JSON.parse(row.event).type);
	return { ...f, storage, deliver, events };
}

describe("P2.1k3 V9: delayed durable restore", () => {
	const tick = Date.UTC(2026, 11, 24, 12, 1);
	const due = tick + 120_000;
	const id = "P2.1k-v3";
	const delayedFixture = (source) => alarmFixture(tick, id, "DELAYED", source);
	it("syncs STOPPED_12 before arming once, then restores from SQLite only on the original alarm", async () => {
		const {
			schedule,
			restart,
			deliver,
			ns,
			read,
			storage,
			container,
			port,
			events,
			checkpoints,
		} = delayedFixture();
		const sync = [];
		storage.sync.mockImplementation(async () => {
			sync.push([read().status, storage.setAlarm.mock.calls.length]);
		});
		await schedule();
		expect(ns.get).toHaveBeenCalledWith(id);
		expect(read()).toMatchObject({
			status: "offline",
			revision: 12,
			lastAt: tick,
		});
		expect(container.running).toBe(false);
		expect(sync).toEqual([
			["computing12", 0],
			["saved", 0],
			["offline", 0],
			["offline", 1],
		]);
		expect(storage.getAlarm).toHaveBeenCalled();
		expect(await storage.getAlarm()).toBe(due);
		restart();
		await schedule();
		expect(events()).toEqual(["RESERVE_12", "SAVE_12", "STOPPED_12"]);
		expect(storage.setAlarm).toHaveBeenCalledOnce();
		expect(await storage.getAlarm()).toBe(due);
		expect(port.fetch).toHaveBeenCalledTimes(2);
		await deliver();
		expect(read()).toMatchObject({
			status: "ended",
			code: "MATCH",
			revision: 13,
		});
		await deliver();
		expect(events()).toEqual([
			"RESERVE_12",
			"SAVE_12",
			"STOPPED_12",
			"RESERVE_13",
			"SAVE_13",
			"STOPPED_13",
		]);
		expect(checkpoints().map((row) => row.revision)).toEqual([12, 13]);
		expect(container.start).toHaveBeenCalledTimes(2);
		expect(container.destroy).toHaveBeenCalledTimes(2);
		expect(port.fetch).toHaveBeenCalledTimes(4);
		expect(port.fetch.mock.calls[3][1].body).toBe(replies[12].snapshot);
		expect(storage.setAlarm).toHaveBeenCalledOnce();
		const traces = log.mock.calls.map(([text]) => JSON.parse(text));
		expect(traces.filter((row) => row.event === "ARMED")).toEqual([
			{ event: "ARMED", at: tick, due },
		]);
		expect(traces).toContainEqual(
			expect.objectContaining({
				event: "WAKE",
				scheduledTime: due,
				code: "ADMIT",
			}),
		);
		expect(traces).toContainEqual(
			expect.objectContaining({ event: "WAKE_RESULT", code: "MATCH" }),
		);
	});
	it("uses the actual durable stop time, not the Cron tick, as the origin", async () => {
		const { container, schedule, storage, deliver, read } = delayedFixture();
		const destroy = container.destroy.getMockImplementation();
		container.destroy.mockImplementationOnce(async () => {
			vi.setSystemTime(tick + 75_000);
			await destroy();
		});
		await schedule();
		const scheduledTime = due + 75_000;
		expect(await storage.getAlarm()).toBe(scheduledTime);
		await deliver(scheduledTime + 59_999, { scheduledTime });
		expect(read().status).toBe("ended");
	});
	it.each([
		["wrong timestamp", due, { scheduledTime: due - 1 }],
		["early", due - 1, {}],
		["late", due + 60_000, {}],
		["retry flag", due, { isRetry: true }],
		["retry count", due, { retryCount: 1 }],
	])("rejects %s without effects", async (_name, now, info) => {
		const { schedule, deliver, read, events, storage, container, port } =
			delayedFixture();
		await schedule();
		const before = read();
		storage.sync.mockClear();
		await deliver(now, info);
		expect(read()).toEqual(before);
		expect(events()).toHaveLength(3);
		expect(storage.sync).not.toHaveBeenCalled();
		expect(storage.setAlarm).toHaveBeenCalledOnce();
		expect(storage.deleteAlarm).not.toHaveBeenCalled();
		expect(container.start).toHaveBeenCalledOnce();
		expect(container.destroy).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
	it.each(["disarmed", "different tick", "wrong mode", "old singleton"])(
		"does not wake with %s",
		async (reason) => {
			const { ctx, env, schedule, deliver, read, storage, container, port } =
				delayedFixture();
			await schedule();
			if (reason === "disarmed") delete env.PROBE_AT;
			if (reason === "different tick") env.PROBE_AT = String(tick - 60_000);
			if (reason === "wrong mode") delete env.PROBE_WAKE;
			if (reason === "old singleton")
				ctx.id.equals = (name) => name === singleton;
			await deliver();
			expect(read().status).toBe("offline");
			expect(storage.setAlarm).toHaveBeenCalledOnce();
			expect(container.start).toHaveBeenCalledOnce();
			expect(port.fetch).toHaveBeenCalledTimes(2);
		},
	);
	it.each(["set", "verification", "sync"])(
		"fails closed on alarm %s failure, even after redelivery",
		async (phase) => {
			const { schedule, deliver, read, storage, container, port } =
				delayedFixture();
			if (phase === "set")
				storage.setAlarm.mockRejectedValueOnce(Error("sensitive-detail"));
			if (phase === "verification") storage.getAlarm.mockResolvedValue(null);
			if (phase === "sync") {
				let failed = false;
				storage.sync.mockImplementation(async () => {
					if (!failed && storage.setAlarm.mock.calls.length) {
						failed = true;
						throw Error("sensitive-detail");
					}
				});
			}
			await schedule();
			expect(read()).toMatchObject({ status: "failed", revision: 12 });
			await schedule();
			await deliver();
			expect(storage.setAlarm).toHaveBeenCalledOnce();
			expect(container.start).toHaveBeenCalledOnce();
			expect(port.fetch).toHaveBeenCalledTimes(2);
		},
	);
	it("rejects corrupted offline bytes before RESERVE_13 and never retries", async () => {
		const { db, schedule, deliver, events, read, storage, container, port } =
			delayedFixture();
		await schedule();
		db.exec(
			"UPDATE checkpoint SET snapshot=replace(snapshot,'P2.1k','P2.1x') WHERE revision=12",
		);
		await deliver();
		await deliver();
		expect(read()).toMatchObject({ status: "failed", revision: 12 });
		expect(events()).not.toContain("RESERVE_13");
		expect(storage.setAlarm).toHaveBeenCalledOnce();
		expect(container.start).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
	it("does not start or POST if RESERVE_13 sync reaches due + 60 seconds", async () => {
		const { schedule, deliver, read, events, storage, container, port } =
			delayedFixture();
		await schedule();
		storage.sync.mockImplementation(async () => {
			if (read().status === "computing13") vi.setSystemTime(due + 60_000);
		});
		await deliver(due + 59_999);
		expect(events()).toContain("RESERVE_13");
		expect(read()).toMatchObject({ status: "failed", revision: 12 });
		expect(storage.setAlarm).toHaveBeenCalledOnce();
		expect(container.start).toHaveBeenCalledOnce();
		expect(port.fetch).toHaveBeenCalledTimes(2);
	});
	it("records LOST on valid delivery after interrupted computing13, without another POST", async () => {
		const root = mkdtempSync(join(tmpdir(), "restore-alarm-"));
		onTestFinished(() => rmSync(root, { recursive: true, force: true }));
		const file = join(root, "computing13");
		const first = delayedFixture();
		await first.schedule();
		first.storage.sync.mockImplementation(async () => {
			if (first.read().status === "computing13")
				first.db.prepare("VACUUM INTO ?").run(file);
		});
		await first.deliver();
		const cold = delayedFixture(file);
		expect(cold.read().status).toBe("computing13");
		// An invalid wake has no authority even to record a recovery veto.
		await cold.deliver(due, { isRetry: true, retryCount: 1 });
		await cold.deliver(due, { scheduledTime: due + 1 });
		expect(cold.read().status).toBe("computing13");
		expect(cold.storage.sync).not.toHaveBeenCalled();
		expect(cold.container.destroy).not.toHaveBeenCalled();
		await cold.deliver();
		expect(cold.read()).toMatchObject({
			status: "halted",
			code: "LOST",
			revision: 12,
		});
		await cold.deliver();
		expect(cold.events()).toEqual([
			"RESERVE_12",
			"SAVE_12",
			"STOPPED_12",
			"RESERVE_13",
			"RECOVER",
		]);
		expect(cold.storage.setAlarm).not.toHaveBeenCalled();
		expect(cold.container.start).not.toHaveBeenCalled();
		expect(cold.port.fetch).not.toHaveBeenCalled();
	});
});

describe("P2.1m V2: delayed restore with concurrent SOL protection", () => {
	const tick = Date.UTC(2026, 11, 25, 12, 1),
		due = tick + 120000,
		id = "P2.1m-v1";
	const interlock = () => alarmFixture(tick, id, "INTERLOCK");
	const logs = (event) =>
		log.mock.calls
			.map(([text]) => JSON.parse(text))
			.filter((row) => row.event === event);
	const posts = (f) =>
		f.port.fetch.mock.calls
			.filter(([, opts]) => opts.method === "POST")
			.map(([url]) => new URL(url).pathname);
	function projection(f, id) {
		return f.db
			.prepare(
				"SELECT seq,event,state FROM interlock_journal WHERE runId=? ORDER BY seq",
			)
			.all(id)
			.map((row) => [
				row.seq,
				JSON.parse(row.event).type,
				JSON.parse(row.state).status,
			]);
	}
	const exits = (f) =>
		f.db
			.prepare("SELECT runId,seq,exit FROM interlock_exit")
			.all()
			.map((row) => [row.runId, row.seq, JSON.parse(row.exit)]);
	async function wake(f, respond) {
		const posted = Promise.withResolvers();
		const original = f.port.fetch.getMockImplementation();
		f.port.fetch.mockImplementation((url, opts) => {
			if (!url.endsWith("/13")) return original(url, opts);
			posted.resolve(Date.now());
			return respond();
		});
		const job = f.deliver();
		// Wait for real WebCrypto verification, not a guessed number of microtasks.
		expect(await Promise.race([posted.promise, job])).toBe(due);
		return { job };
	}
	it.each([
		[400, "MATCH"],
		[0, "NO_OVERLAP"],
	])(
		"reports concurrency independently from restore for headers after %i ms",
		async (delay, code) => {
			const f = interlock();
			await f.schedule();
			expect(f.ns.get).toHaveBeenCalledWith(id);
			expect(f.controller.noRetry).toHaveBeenCalledOnce();
			expect(f.read()).toMatchObject({ status: "offline", revision: 12 });
			expect(await f.storage.getAlarm()).toBe(due);
			f.restart();
			await f.schedule();
			expect(f.storage.setAlarm).toHaveBeenCalledOnce();
			expect(posts(f)).toEqual(["/12"]);
			const { job } = await wake(f, async () => {
				if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
				return Response.json(replies[13]);
			});
			const prepared = [
				[1, "PUBLISH", "watching"],
				[2, "BEGIN", "computing"],
			];
			for (const run of ["crossing", "control"])
				expect(projection(f, run)).toEqual(prepared);
			await vi.advanceTimersByTimeAsync(249);
			expect(exits(f)).toEqual([]);
			expect(f.read()).toMatchObject({ status: "computing13", revision: 12 });
			expect(f.checkpoints().map((row) => row.revision)).toEqual([12]);
			expect(logs("INTERLOCK")).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			if (delay) {
				expect(f.read().status).toBe("computing13");
				expect(f.container.running).toBe(true);
				expect(exits(f)).toHaveLength(1);
				expect(projection(f, "crossing").at(-1)).toEqual([3, "BOOK", "closed"]);
				expect(projection(f, "control").at(-1)).toEqual([
					3,
					"BOOK",
					"computing",
				]);
				await vi.advanceTimersByTimeAsync(delay - 250);
			}
			await job;
			expect(f.read()).toMatchObject({
				status: "ended",
				code: "MATCH",
				revision: 13,
			});
			expect(logs("INTERLOCK")).toEqual([{ event: "INTERLOCK", code }]);
			expect(logs("WAKE_RESULT")).toEqual([
				expect.objectContaining({ code: "MATCH" }),
			]);
			expect(faults()).toEqual([]);
			expect(f.db.prepare("SELECT * FROM interlock_trial").all()).toEqual([
				{
					id: 1,
					post: due,
					begin: due + 250,
					sync: due + 250,
					headers: due + delay,
					code,
				},
			]);
			expect(projection(f, "crossing")).toEqual([
				...prepared,
				[3, "BOOK", "closed"],
			]);
			expect(projection(f, "control")).toEqual([
				...prepared,
				[3, "BOOK", "computing"],
				[4, "RESULT", "flat"],
			]);
			expect(exits(f)).toEqual([
				[
					"crossing",
					3,
					expect.objectContaining({
						productId: "SOL-USD",
						revision: 12,
						vwap: 165,
					}),
				],
			]);
			expect(f.events()).toEqual([
				"RESERVE_12",
				"SAVE_12",
				"STOPPED_12",
				"RESERVE_13",
				"SAVE_13",
				"STOPPED_13",
			]);
			expect(f.checkpoints().map((row) => hash(row.snapshot))).toEqual([
				replies[12].proof.snapshotHash,
				replies[13].proof.snapshotHash,
			]);
			await f.deliver(Date.now());
			expect(posts(f)).toEqual(["/12", "/13"]);
			expect(logs("INTERLOCK")).toHaveLength(1);
			expect(f.container.start).toHaveBeenCalledTimes(2);
			expect(f.container.destroy).toHaveBeenCalledTimes(2);
			expect(f.container.running).toBe(false);
		},
	);
	it.each([
		"previous day",
		"expired tick",
		"old singleton",
		"disarmed",
		"DELAYED mode",
	])("does not arm on %s", async (reason) => {
		const f = interlock();
		if (reason === "previous day") {
			const wrong = tick - 86400000;
			vi.setSystemTime(wrong);
			f.controller.scheduledTime = wrong;
			f.env.PROBE_AT = String(wrong);
		}
		if (reason === "expired tick") vi.setSystemTime(tick + 60000);
		if (reason === "old singleton")
			f.ctx.id.equals = (name) => name === "P2.1k-v3";
		if (reason === "disarmed") delete f.env.PROBE_AT;
		if (reason === "DELAYED mode") f.env.PROBE_WAKE = "DELAYED";
		await f.schedule();
		expect(f.controller.noRetry).toHaveBeenCalledOnce();
		expect(f.db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
		expect(f.storage.setAlarm).not.toHaveBeenCalled();
		expect(f.container.start).not.toHaveBeenCalled();
		expect(f.port.fetch).not.toHaveBeenCalled();
	});
	it("refuses retries, late or foreign alarms and wakes only its own singleton", async () => {
		const f = interlock();
		await f.schedule();
		const original = f.read();
		f.storage.sync.mockClear();
		await f.deliver(due, { retryCount: 1, isRetry: true });
		await f.deliver(due, { scheduledTime: due + 1 });
		await f.deliver(due + 60000);
		f.ctx.id.equals = (name) => name === "P2.1k-v3";
		await f.deliver();
		expect(f.read()).toEqual(original);
		expect(f.storage.sync).not.toHaveBeenCalled();
		expect(posts(f)).toEqual(["/12"]);
		expect(logs("INTERLOCK")).toEqual([]);
	});
	it("does not run a deferred book after transport rejection or resend on duplicate wake", async () => {
		const f = interlock();
		await f.schedule();
		const { job } = await wake(f, async () => {
			throw Error("sensitive-detail");
		});
		await vi.advanceTimersByTimeAsync(0);
		await job;
		expect(f.read()).toMatchObject({ status: "failed", revision: 12 });
		const syncs = f.storage.sync.mock.calls.length;
		await vi.advanceTimersByTimeAsync(1000);
		await f.deliver(Date.now());
		expect(f.storage.sync).toHaveBeenCalledTimes(syncs);
		expect(exits(f)).toEqual([]);
		expect(projection(f, "crossing")).toHaveLength(2);
		expect(f.container.running).toBe(false);
		expect(posts(f)).toEqual(["/12", "/13"]);
		expect(logs("INTERLOCK")).not.toContainEqual({
			event: "INTERLOCK",
			code: "MATCH",
		});
	});
});
