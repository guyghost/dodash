import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import {
	settleReconciliation,
	snapshotDigest,
} from "./reconcile-settlement.mjs";
import { advanceReconciliation } from "./reconcile-step.mjs";
import handler, { ContainerProbe } from "./reconcile-worker.ts";

vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	},
}));
const tick = Date.UTC(2026, 11, 25, 12, 1),
	singleton = "P2.1o-v1";
const runtime = { node: "v22.23.3", platform: "linux", arch: "x64" };
const replies = {};
// Compute the synthetic P2.1k and P2.1n witnesses once, without an external
// fixture directory. Only the container's runtime labels are simulated.
beforeAll(async () => {
	for (const revision of [12, 13]) {
		const raw = execFileSync(
			process.execPath,
			[join(import.meta.dirname, "restore.mjs"), `--${revision}`],
			{
				input: replies[12]?.snapshot,
				encoding: "utf8",
				timeout: 110000,
				env: {},
			},
		);
		const { proof, snapshot } = JSON.parse(raw);
		expect(snapshotDigest(snapshot)).toBe(proof.snapshotHash);
		replies[revision] = { proof: { ...proof, ...runtime }, snapshot };
	}
	replies.settle = { bootId: replies[13].proof.bootId };
	replies[14] = { bootId: randomUUID(), ...runtime };
	for (const id of ["control", "crossing"]) {
		const settled = settleReconciliation(
			id,
			replies[12].snapshot,
			replies[13].snapshot,
		);
		replies.settle[id] = settled;
		replies[14][id] = await advanceReconciliation(id, settled.snapshot);
	}
}, 250000);

let log;
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(tick);
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw Error("NETWORK_FORBIDDEN");
		}),
	);
	log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	const calls = log.mock.calls,
		requests = fetch.mock.calls.length;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	expect(requests).toBe(0);
	expect(JSON.stringify(calls)).not.toMatch(
		/sensitive-detail|pockets|history|candles/,
	);
});
const codes = () =>
	log.mock.calls
		.map(([text]) => JSON.parse(text))
		.filter((row) => row.event === "P2.1o")
		.map((row) => row.code);

function fixture({ at = tick, delay = 400, change } = {}) {
	vi.setSystemTime(at);
	const db = new DatabaseSync(":memory:");
	onTestFinished(() => db.close());
	const table = (name) =>
		db.prepare("SELECT name FROM sqlite_schema WHERE name=?").get(name);
	const trial = () =>
		table("trial_log")
			? db.prepare("SELECT * FROM trial_log ORDER BY seq").all()
			: [];
	const state = () => JSON.parse(trial().at(-1).state);
	const events = () => trial().map((r) => JSON.parse(r.event).type);
	let alarm = null;
	const synced = [];
	const storage = {
		sql: {
			exec(text, ...args) {
				const stmt = db.prepare(text);
				if (!stmt.columns().length)
					return { rowsWritten: stmt.run(...args).changes };
				const rows = stmt.all(...args);
				return {
					toArray: () => rows,
					one: () => {
						if (rows.length !== 1) throw Error("INVALID_ROW");
						return rows[0];
					},
				};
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
			synced.push(events().at(-1));
		}),
		setAlarm: vi.fn(async (time) => {
			alarm = Number(time);
		}),
		getAlarm: vi.fn(async () => alarm),
		deleteAlarm: vi.fn(async () => {
			alarm = null;
		}),
	};
	const posted = Promise.withResolvers();
	const posts = [];
	const port = {
		fetch: vi.fn(async (url, opts) => {
			const path = new URL(url).pathname.slice(1);
			if (path === "health" && opts.method === "GET") return new Response("ok");
			if (opts.method !== "POST" || !Object.hasOwn(replies, path))
				throw Error("INVALID_REQUEST");
			posts.push({
				path,
				body: opts.body,
				synced: synced.at(-1),
				boot: container.start.mock.calls.length,
			});
			if (path === "13") {
				posted.resolve(true);
				if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
			}
			const payload = structuredClone(replies[path]);
			change?.(path, payload);
			return Response.json(payload);
		}),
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
	const ns = { idFromName: vi.fn((name) => name), get: vi.fn(() => fresh()) };
	const env = { PROBE: ns, PROBE_AT: String(at) };
	const fresh = () => new ContainerProbe(ctx, env);
	const controller = { scheduledTime: at, noRetry: vi.fn() };
	const schedule = () => handler.scheduled(controller, env);
	// Recreate the Durable Object on every delivery. Only the SQL state and its
	// alarm survive; a rejected or retried delivery cannot borrow JS state.
	async function deliver(time = alarm, info = {}) {
		vi.setSystemTime(time);
		const event = {
			scheduledTime: time,
			retryCount: 0,
			isRetry: false,
			...info,
		};
		if (event.scheduledTime === alarm) alarm = null;
		await fresh().alarm(event);
	}
	async function second(onPost) {
		const job = deliver();
		if (await Promise.race([posted.promise, job])) {
			await vi.advanceTimersByTimeAsync(250);
			onPost?.();
			await vi.advanceTimersByTimeAsync(Math.max(0, delay - 250));
		}
		await job;
	}
	return {
		db,
		table,
		state,
		events,
		storage,
		posts,
		port,
		container,
		ctx,
		env,
		ns,
		controller,
		schedule,
		fresh,
		deliver,
		second,
		paths: () => posts.map((p) => p.path),
	};
}

const due13 = tick + 120000,
	due14 = due13 + 400 + 120000;
const settlement = ["12", "13", "settle"];
const ledger = (f) =>
	f.table("reconcile_exit")
		? f.db.prepare("SELECT * FROM reconcile_exit").all()
		: [];
const books = (f) =>
	f.table("reconcile_journal")
		? f.db
				.prepare(
					"SELECT id,seq,event,snapshot FROM reconcile_journal ORDER BY id,seq",
				)
				.all()
		: [];

describe("P2.1o V2: SOL settlement bound to the durable crossing", () => {
	it("reserves and syncs before four POSTs, settles on boot 13, then replays both branches on a fresh boot", async () => {
		const f = fixture();
		expect((await handler.fetch()).status).toBe(403);
		expect((await f.fresh().fetch()).status).toBe(403);
		await f.schedule();
		expect(f.controller.noRetry).toHaveBeenCalledOnce();
		expect(f.ns.get).toHaveBeenCalledWith(singleton);
		expect(f.state()).toMatchObject({
			status: "waiting13",
			boot12: replies[12].proof.bootId,
		});
		expect(await f.storage.getAlarm()).toBe(due13);
		expect(f.container.running).toBe(false);
		expect(f.paths()).toEqual(["12"]);
		expect(codes().at(-1)).toBe("ARMED");
		await f.schedule();
		expect(f.storage.setAlarm).toHaveBeenCalledOnce();
		await f.second(() => {
			expect(f.paths()).toEqual(["12", "13"]);
			expect(f.state().status).toBe("running13");
			expect(
				f.db.prepare("SELECT COUNT(*) AS n FROM interlock_exit").get().n,
			).toBe(1);
			expect(ledger(f)).toEqual([]);
		});
		expect(f.state()).toMatchObject({
			status: "waiting14",
			boot13: replies[13].proof.bootId,
		});
		expect(f.paths()).toEqual(settlement);
		expect(f.container.running).toBe(false);
		expect(await f.storage.getAlarm()).toBe(due14);
		expect(codes().at(-1)).toBe("ARMED");
		const exit = JSON.parse(
			f.db.prepare("SELECT exit FROM interlock_exit").get().exit,
		);
		expect(JSON.parse(f.posts[2].body)).toEqual(exit);
		expect(exit).toMatchObject({
			productId: "SOL-USD",
			revision: 12,
			vwap: 165,
		});
		expect(ledger(f)).toHaveLength(1);
		expect(JSON.parse(ledger(f)[0].exit)).toEqual({
			exit,
			broker: replies.settle.crossing.event.broker,
		});
		expect(books(f)).toHaveLength(2);
		expect(snapshotDigest(f.posts[1].body)).toBe(
			replies[12].proof.snapshotHash,
		);
		await f.deliver(Date.now(), { scheduledTime: due13 });
		expect(f.storage.setAlarm).toHaveBeenCalledTimes(2);
		expect(f.paths()).toEqual(settlement);
		await f.deliver();
		expect(f.state()).toMatchObject({
			status: "ended",
			code: "MATCH",
			boot14: replies[14].bootId,
		});
		expect(codes().at(-1)).toBe("MATCH");
		expect(f.events()).toEqual([
			"RESERVE_12",
			"STOPPED_12",
			"RESERVE_13",
			"AUTHORIZE_SETTLEMENT",
			"SETTLED",
			"STOPPED_13",
			"RESERVE_14",
			"SAVE_14",
			"STOPPED_14",
		]);
		expect(
			f.posts.map(({ path, synced, boot }) => [path, synced, boot]),
		).toEqual([
			["12", "RESERVE_12", 1],
			["13", "RESERVE_13", 2],
			["settle", "AUTHORIZE_SETTLEMENT", 2],
			["14", "RESERVE_14", 3],
		]);
		const pair = JSON.parse(f.posts[3].body);
		expect(Object.keys(pair).sort()).toEqual(["control", "crossing"]);
		expect(books(f)).toHaveLength(4);
		for (const row of books(f)) {
			const expected =
				row.seq === 1 ? replies.settle[row.id].snapshot : replies[14][row.id];
			expect(snapshotDigest(row.snapshot)).toBe(snapshotDigest(expected));
			if (row.seq === 1)
				expect(snapshotDigest(pair[row.id])).toBe(snapshotDigest(row.snapshot));
			else
				expect(JSON.parse(row.event)).toMatchObject({
					type: "RESUME",
					parent: snapshotDigest(pair[row.id]),
					revision: 14,
				});
		}
		await f.deliver(due14);
		expect(f.paths()).toEqual([...settlement, "14"]);
		expect(ledger(f)).toHaveLength(1);
		expect(f.container.start.mock.calls).toEqual(
			Array(3).fill([{ enableInternet: false }]),
		);
		expect(f.container.destroy).toHaveBeenCalledTimes(3);
		expect(f.container.running).toBe(false);
		expect(await f.storage.getAlarm()).toBeNull();
	});
	it.each(["disarmed", "previous day", "expired", "old object"])(
		"refuses %s before starting a process",
		async (reason) => {
			const f = fixture({
				at: reason === "previous day" ? tick - 86400000 : tick,
			});
			if (reason === "disarmed") delete f.env.PROBE_AT;
			if (reason === "expired") vi.setSystemTime(tick + 60000);
			if (reason === "old object") f.ctx.id.equals = (id) => id === "P2.1m-v1";
			await f.schedule();
			expect(f.controller.noRetry).toHaveBeenCalledOnce();
			expect(f.events()).toEqual([]);
			expect(f.container.start).not.toHaveBeenCalled();
			expect(f.storage.setAlarm).not.toHaveBeenCalled();
		},
	);
	it("admits December 26 but refuses a retry, early, late or mismatched alarm", async () => {
		const f = fixture({ at: tick + 86400000 });
		await f.schedule();
		const due = due13 + 86400000;
		expect(await f.storage.getAlarm()).toBe(due);
		await f.deliver(due - 1, { scheduledTime: due });
		await f.deliver(due, { scheduledTime: due + 1 });
		await f.deliver(due, { isRetry: true, retryCount: 1 });
		await f.deliver(due + 60000, { scheduledTime: due });
		expect(f.paths()).toEqual(["12"]);
		expect(f.state().status).toBe("waiting13");
		expect(f.storage.setAlarm).toHaveBeenCalledOnce();
	});
	it("does not settle a valid reference response with instant headers and NO_OVERLAP", async () => {
		const f = fixture({ delay: 0 });
		await f.schedule();
		await f.second();
		expect(f.db.prepare("SELECT code FROM interlock_trial").get().code).toBe(
			"NO_OVERLAP",
		);
		expect(f.state().status).toBe("failed");
		await f.deliver(due13);
		expect(f.paths()).toEqual(["12", "13"]);
		expect(ledger(f)).toEqual([]);
		expect(f.storage.setAlarm).toHaveBeenCalledOnce();
		expect(f.container.running).toBe(false);
	});

	it.each(["sync", "missing exit"])(
		"blocks settlement at the authorization boundary: %s",
		async (failure) => {
			const f = fixture();
			await f.schedule();
			const sync = f.storage.sync.getMockImplementation();
			let injected = false;
			f.storage.sync.mockImplementation(async () => {
				if (!injected && f.events().at(-1) === "AUTHORIZE_SETTLEMENT") {
					injected = true;
					if (failure === "sync") throw Error("sensitive-detail");
					f.db.exec("DELETE FROM interlock_exit");
				}
				await sync();
			});
			await f.second();
			expect(injected).toBe(true);
			expect(f.state().status).toBe("failed");
			await f.deliver(due13);
			expect(f.paths()).toEqual(["12", "13"]);
			expect(f.container.running).toBe(false);
			expect(ledger(f)).toEqual([]);
		},
	);
	it.each([
		"foreign boot",
		"altered bytes",
		"bad fee",
		"uncertain response",
		"rollback",
	])(
		"does not repeat settlement or leave half a journal on %s",
		async (failure) => {
			const f = fixture({
				change(path, reply) {
					if (path !== "settle") return;
					if (failure === "foreign boot")
						reply.bootId = replies[12].proof.bootId;
					if (failure === "altered bytes") reply.crossing.snapshot += " ";
					if (failure === "bad fee") reply.crossing.event.broker.fee *= 2;
					if (failure === "uncertain response") throw Error("sensitive-detail");
				},
			});
			await f.schedule();
			if (failure === "rollback")
				f.db.exec(
					`CREATE TRIGGER refuse_sale BEFORE INSERT ON reconcile_exit BEGIN SELECT RAISE(ABORT,'sensitive-detail'); END`,
				);
			await f.second();
			expect(f.state().status).toBe("failed");
			expect(codes().at(-1)).toBe("FAILED");
			await f.deliver(due13);
			expect(f.paths()).toEqual(settlement);
			expect(ledger(f)).toEqual([]);
			expect(books(f)).toEqual([]);
			expect(f.container.destroy).toHaveBeenCalledTimes(2);
			expect(f.storage.setAlarm).toHaveBeenCalledOnce();
		},
	);
	it.each(["ledger", "projection", "snapshot", "checkpoint"])(
		"authenticates the durable %s on a cold wake before sending /14",
		async (corruption) => {
			const f = fixture();
			await f.schedule();
			await f.second();
			expect(f.state().status).toBe("waiting14");
			f.db.exec(
				{
					ledger: "DELETE FROM reconcile_exit",
					projection: "DELETE FROM interlock_exit",
					snapshot: `UPDATE reconcile_journal SET snapshot=snapshot||' ' WHERE id='crossing'`,
					checkpoint: `UPDATE checkpoint SET snapshot=snapshot||' ' WHERE revision=13`,
				}[corruption],
			);
			await f.deliver();
			expect(f.state().status).toBe("failed");
			expect(f.events()).not.toContain("RESERVE_14");
			await f.deliver(due14);
			expect(f.paths()).toEqual(settlement);
			expect(f.container.start).toHaveBeenCalledTimes(2);
		},
	);
	it("retains the single sale but never arms /14 after a lost settlement sync", async () => {
		const f = fixture();
		await f.schedule();
		let lost = false;
		const sync = f.storage.sync.getMockImplementation();
		f.storage.sync.mockImplementation(async () => {
			if (!lost && ledger(f).length) {
				lost = true;
				throw Error("sensitive-detail");
			}
			await sync();
		});
		await f.second();
		expect(lost).toBe(true);
		expect(f.state().status).toBe("failed");
		await f.deliver(due13);
		expect(f.paths()).toEqual(settlement);
		expect(books(f)).toHaveLength(2);
		expect(ledger(f)).toHaveLength(1);
		expect(f.storage.setAlarm).toHaveBeenCalledOnce();
		expect(f.container.running).toBe(false);
	});
	it.each(["altered bytes", "duplicate boot", "rollback", "shutdown"])(
		"withholds final MATCH after /14 %s failure",
		async (failure) => {
			const f = fixture({
				change(path, reply) {
					if (path === "14" && failure === "altered bytes")
						reply.control = reply.crossing;
					if (path === "14" && failure === "duplicate boot")
						reply.bootId = replies[13].proof.bootId;
				},
			});
			await f.schedule();
			await f.second();
			if (failure === "rollback")
				f.db.exec(
					`CREATE TRIGGER refuse_resume BEFORE INSERT ON reconcile_journal WHEN NEW.id='crossing' AND NEW.seq=2 BEGIN SELECT RAISE(ABORT,'sensitive-detail'); END`,
				);
			if (failure === "shutdown")
				f.container.destroy.mockRejectedValueOnce(Error("sensitive-detail"));
			await f.deliver();
			expect(f.state().status).toBe("failed");
			expect(codes()).not.toContain("MATCH");
			await f.deliver(due14);
			expect(f.paths()).toEqual([...settlement, "14"]);
			expect(ledger(f)).toHaveLength(1);
			expect(books(f)).toHaveLength(failure === "shutdown" ? 4 : 2);
			expect(f.container.destroy).toHaveBeenCalledTimes(3);
		},
	);
});
