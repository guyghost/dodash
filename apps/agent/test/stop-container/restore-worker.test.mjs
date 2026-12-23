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
