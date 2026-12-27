import {
	autonomousQualificationImage as image,
	autonomousQualificationOwner as owner,
} from "@dodash/models";
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { createAutonomousEngine } from "../../scripts/paper-stop-autonomous-engine.mjs";
import { createEngineClient } from "./engine.mjs";
import { createJournalStorage } from "./journal-node.mjs";
import { qualificationIdentity } from "./qualification-engine.mjs";
import { qualificationEconomy } from "./qualification-inputs.mjs";
import { qualificationJournal } from "./qualification-journal.mjs";
import { qualificationWorker } from "./qualification-worker.mjs";
import { endpoint, reply } from "./wire.mjs";

const probeAt = Date.UTC(2026, 11, 28, 12, 34),
	version = "d7977ce2-fc62-4940-8aba-84df034468c0";
const id = { owner, probeAt, version, image };
class Base {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
const frames = [];
// Native results once, served over an exact byte-for-byte injected port. The
// second client must not replay even the first request to this real-side port.
async function record() {
	const native = createAutonomousEngine();
	let step;
	const client = createEngineClient({
		...qualificationIdentity(),
		destroy: () => native.close(),
		async request(_, init) {
			const frame = JSON.parse(init.body);
			let result;
			if (frame.kind === "CANDIDATE")
				step = result = await native.candidate(frame.data);
			else if (frame.kind === "PUBLISH") result = await native.publish(step);
			else {
				result = await native.book(frame.data);
				if (!result.fill) result = { unchanged: frame.parentHash };
			}
			const body = reply(frame, result);
			frames.push({ request: init.body, body });
			return Response.json(body);
		},
	});
	try {
		const economy = qualificationEconomy();
		for (let i = 1; i <= 8; i++) await economy.advance(client, i);
	} finally {
		await client.close();
	}
}
function fixture() {
	let at = probeAt + 1;
	const { AutonomousOwner, worker } = qualificationWorker(Base, {
		now: () => at,
	});
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	const read = () => qualificationJournal(storage).read();
	const trace = [],
		posts = [];
	const request = vi.fn(async (url, init) => {
		expect(url).toBe(endpoint);
		expect(init.redirect).toBe("error");
		if (init.method === "GET") return new Response(null, { status: 403 });
		expect(init.method).toBe("POST");
		const seq = posts.length + 1;
		const { state } = read();
		expect(state.pending.seq).toBe(seq);
		expect(init.body).toBe(frames[seq - 1].request);
		posts.push(seq);
		return Response.json(frames[seq - 1].body);
	});
	const container = {
		running: false,
		images: { base: { name: "pinned" } },
		start: vi.fn(() => {
			trace.push(read().state.phase);
			container.running = true;
		}),
		setInactivityTimeout: vi.fn(),
		getTcpPort: vi.fn((port) => {
			expect(port).toBe(8080);
			return { fetch: request };
		}),
		destroy: vi.fn(async () => {
			trace.push(read().state.phase);
			container.running = false;
		}),
	};
	const ctx = { storage, container, id: { equals: (name) => name === owner } };
	const env = {
		VERSION: { id: version },
		IMAGE: image,
		PROBE_AT: probeAt,
		OWNER: {
			idFromName: vi.fn((s) => s),
			get: vi.fn((name) => {
				expect(name).toBe(owner);
				return stub;
			}),
		},
	};
	const stub = new AutonomousOwner(ctx, env);
	const controller = {
		scheduledTime: probeAt,
		cron: "34 12 28 12 *",
		noRetry: vi.fn(),
	};
	return {
		worker,
		env,
		ctx,
		controller,
		stub,
		container,
		storage,
		read,
		trace,
		posts,
		request,
		setTime: (value) => {
			at = value;
		},
		tick: () => worker.scheduled(controller, env),
	};
}
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
it("V2: preserves the actual Cron second through RPC and durable TICK; no future or substituted timestamp", async () => {
	const f = fixture();
	f.setTime(probeAt + 53833);
	f.controller.scheduledTime = probeAt + 53000;
	expect(await f.stub.begin(id, probeAt + 53834)).toEqual({ code: "REFUSED" });
	expect(await f.stub.begin(id)).toEqual({ code: "REFUSED" });
	expect(f.container.start).not.toHaveBeenCalled();
	f.request.mockResolvedValue(new Response(null, { status: 200 }));
	await f.tick();
	expect(f.read().rows[0].event).toMatchObject({
		type: "TICK",
		probeAt,
		scheduledTime: probeAt + 53000,
		at: probeAt + 53833,
	});
});
it("V2: denies HTTP and invalid absolute minute, cron, metadata or identity without accessing any object", async () => {
	const f = fixture();
	expect(f.worker.fetch().status).toBe(403);
	expect(f.stub.fetch().status).toBe(403);
	for (const delta of [
		{ scheduledTime: probeAt + 60000 },
		{ cron: "* * * * *" },
		{ scheduledTime: String(probeAt) },
	])
		expect(await f.worker.scheduled({ ...f.controller, ...delta }, f.env)).toBe(
			"REFUSED",
		);
	for (const delta of [
		{ PROBE_AT: String(probeAt) },
		{ IMAGE: "sha256:wrong" },
		{ VERSION: { id: "local" } },
	])
		expect(await f.worker.scheduled(f.controller, { ...f.env, ...delta })).toBe(
			"REFUSED",
		);
	for (const now of [probeAt - 1, probeAt + 60000]) {
		f.setTime(now);
		expect(await f.tick()).toBe("REFUSED");
	}
	expect(f.env.OWNER.idFromName).not.toHaveBeenCalled();
	expect(f.controller.noRetry).toHaveBeenCalledTimes(8);
	f.setTime(probeAt);
	f.ctx.id.equals = () => false;
	expect(await f.stub.begin(id, probeAt)).toEqual({ code: "REFUSED" });
	expect(await f.stub.veto()).toEqual({ code: "REFUSED" });
	await f.stub.alarm();
	expect(f.read().state.phase).toBe("idle");
	expect(f.container.start).not.toHaveBeenCalled();
});
it.each([
	"missing-image",
	"already-live",
	"tick-sync",
	"alarm-sync",
	"alarm-mismatch",
	"start-sync",
	"late-start",
])("V2: no launch on %s", async (kind) => {
	const f = fixture();
	let sync = 0;
	if (kind === "missing-image") delete f.container.images;
	if (kind === "already-live") f.container.running = true;
	if (kind === "alarm-mismatch") f.storage.getAlarm = async () => null;
	f.storage.sync = async () => {
		sync++;
		if (sync === 3 && kind === "late-start") f.setTime(probeAt + 90000);
		if (sync === ["tick-sync", "alarm-sync", "start-sync"].indexOf(kind) + 1)
			throw Error("SQL");
	};
	expect(await f.tick()).not.toBe("RECORDED");
	expect(f.container.start).not.toHaveBeenCalled();
	expect(f.request).not.toHaveBeenCalled();
	expect(await f.storage.getAlarm()).toBe(null);
});
it.each([
	new Response(null, { status: 200 }),
	new Response("denied", { status: 403 }),
])("V2: accepts only an empty 403 from the private port", async (response) => {
	const f = fixture();
	f.request.mockResolvedValue(response);
	expect(await f.tick()).not.toBe("RECORDED");
	expect(f.request).toHaveBeenCalledOnce();
	expect(f.read().state.phase).toBe("failed");
	expect(f.container.running).toBe(false);
});
it("V2: caps failed availability probes at 30 and never reboots", async () => {
	vi.useFakeTimers();
	const f = fixture();
	f.request.mockRejectedValue(Error("not ready"));
	const pending = f.tick();
	await vi.advanceTimersByTimeAsync(30000);
	await pending;
	expect(f.request).toHaveBeenCalledTimes(30);
	expect(f.container.start).toHaveBeenCalledOnce();
	expect(f.container.destroy).toHaveBeenCalledOnce();
	expect(f.read().state.code).toBe("UNCERTAIN");
});
it("V2: an independent alarm cancels a blocked engine, a late reply cannot resurrect it", async () => {
	const f = fixture(),
		started = Promise.withResolvers(),
		release = Promise.withResolvers();
	f.request
		.mockImplementationOnce(async () => new Response(null, { status: 403 }))
		.mockImplementationOnce((_, init) => {
			started.resolve(init.signal);
			return release.promise;
		});
	const result = f.tick();
	const signal = await started.promise;
	expect(await f.tick()).toBe("DUPLICATE");
	f.setTime(probeAt + 360000);
	await f.stub.alarm();
	expect(await result).not.toBe("RECORDED");
	expect(signal.aborted).toBe(true);
	expect(f.read().state.code).toBe("EXPIRED");
	expect(f.container.running).toBe(false);
	expect(await f.storage.getAlarm()).toBeNull();
	release.resolve(Response.json({}));
	await Promise.resolve();
	expect(f.request).toHaveBeenCalledTimes(2);
});
it("V2: no POST after loss of synchronization of a reservation", async () => {
	const f = fixture();
	let fault = true;
	f.storage.sync = async () => {
		if (fault && f.read().state.phase === "pending") {
			fault = false;
			throw Error("SQL");
		}
	};
	expect(await f.tick()).not.toBe("RECORDED");
	expect(fault).toBe(false);
	expect(f.request).toHaveBeenCalledOnce();
	expect(f.read().state.seq).toBe(0);
	expect(f.container.running).toBe(false);
});

// Replay up to 22 increasingly large SQL snapshots per fault injection. Only
// extend the Vitest harness timeout; the 2s/50s engine deadlines stay intact.
describe("V2: supervised native qualification over injected port and SQLite", {
	timeout: 30000,
}, () => {
	beforeAll(record, 90000);
	it("consumes START exactly once, restores only the client at seq 4, sells once, then shuts down after independent STOP", async () => {
		const f = fixture();
		const alarm = vi.spyOn(f.storage, "setAlarm");
		const projection = vi.spyOn(f.stub, "projection");
		const resume = vi.spyOn(f.stub, "resume"),
			stop = vi.spyOn(f.stub, "stop");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(await f.tick()).toBe("RECORDED");
		expect(log).toHaveBeenCalledExactlyOnceWith(
			JSON.stringify({ event: "P2.1z4", code: "RECORDED" }),
		);
		expect(f.posts).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(f.trace).toEqual(["starting", "stopping"]);
		expect(f.container.start).toHaveBeenCalledExactlyOnceWith({
			image: f.container.images.base,
			instance: "standard-2",
			enableInternet: false,
		});
		expect(f.container.setInactivityTimeout).toHaveBeenCalledExactlyOnceWith(
			90000,
		);
		expect(alarm).toHaveBeenCalledExactlyOnceWith(probeAt + 360000);
		expect(await f.storage.getAlarm()).toBeNull();
		expect(projection).toHaveBeenCalledTimes(3);
		const { state, rows } = f.read();
		expect(rows).toHaveLength(22);
		expect(state).toMatchObject({
			phase: "ended",
			code: "RECORDED",
			seq: 8,
			sales: 1,
			generation: 5,
		});
		expect(resume).toHaveBeenCalledExactlyOnceWith(id, state.checkpointRoot);
		expect(stop).toHaveBeenCalledExactlyOnceWith(id, state.stopRoot);
		expect(f.container.running).toBe(false);
		expect(await f.tick()).toBe("DUPLICATE");
		expect(f.container.start).toHaveBeenCalledOnce();
	});
	it.each(["root", "state", "lost RPC"])(
		"Cron refuses a substituted checkpoint or loss of channel: %s",
		async (kind) => {
			const f = fixture();
			const read = f.stub.projection.bind(f.stub);
			const resume = vi.spyOn(f.stub, "resume");
			const veto = vi.spyOn(f.stub, "veto");
			f.stub.projection = () => {
				const head = read();
				if (kind === "lost RPC") throw Error("RPC");
				if (kind === "state")
					return {
						...head,
						state: { ...head.state, bookHash: "1".repeat(64) },
					};
				return { ...head, root: "1".repeat(64) };
			};
			expect(await f.tick()).toBe("UNCERTAIN");
			expect(f.posts).toHaveLength(4);
			expect(resume).not.toHaveBeenCalled();
			expect(veto).toHaveBeenCalledOnce();
			expect(f.env.OWNER.get).toHaveBeenCalledTimes(2);
			expect(f.read().state.code).toBe("WATCH_LOST");
			expect(f.container.running).toBe(false);
		},
	);
	it("DO verifies the independent root before RESUME and refuses a foreign version", async () => {
		const f = fixture();
		const receipt = await f.stub.begin(id, probeAt);
		expect(receipt.code).toBe("CHECKPOINT");
		expect(
			await f.stub.resume({ ...id, version: "other" }, receipt.root),
		).toEqual({ code: "REFUSED" });
		expect(await f.stub.resume(id, "1".repeat(64))).toMatchObject({
			code: "MISMATCH",
		});
		expect(f.posts).toHaveLength(4);
		expect(f.container.running).toBe(false);
	});
	it("no positive outcome without supervisor even after eight complete replies", async () => {
		const f = fixture();
		const checkpoint = await f.stub.begin(id, probeAt);
		const sealed = await f.stub.resume(id, checkpoint.root);
		expect(sealed.code).toBe("SEALED");
		expect(f.container.running).toBe(true);
		expect(await f.storage.getAlarm()).toBe(probeAt + 360000);
		await f.stub.stop(id);
		expect(f.read().state.code).toBe("STOP");
		expect(f.read().state.sales).toBe(1);
		expect(f.container.running).toBe(false);
	});
	it("never logs RECORDED if final sync fails after a local SQL commit", async () => {
		const f = fixture(),
			log = vi.spyOn(console, "log").mockImplementation(() => {});
		f.storage.sync = async () => {
			if (f.read().state.phase === "ended") throw Error("SQL");
		};
		expect(await f.tick()).toBe("UNCERTAIN");
		expect(log).toHaveBeenCalledExactlyOnceWith(
			JSON.stringify({ event: "P2.1z4", code: "UNCERTAIN" }),
		);
		expect(f.container.running).toBe(false);
	});
	it.each(["destroy", "alarm", "late"])(
		"no RECORDED if cleanup fails or misses its deadline: %s",
		async (kind) => {
			const f = fixture();
			if (kind === "destroy") f.container.destroy.mockResolvedValue(undefined);
			if (kind === "alarm") f.storage.deleteAlarm = async () => {};
			if (kind === "late")
				f.container.destroy.mockImplementation(() => {
					f.container.running = false;
					f.setTime(probeAt + 345000);
				});
			expect(await f.tick()).not.toBe("RECORDED");
			expect(f.read().state.phase).toBe("failed");
			expect(f.read().state.sales).toBe(1);
			expect(f.container.destroy).toHaveBeenCalledOnce();
		},
	);
});
