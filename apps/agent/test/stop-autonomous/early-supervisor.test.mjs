import { expect, it, onTestFinished, vi } from "vitest";
import { earlyMailboxKey } from "./early-mailbox.mjs";
import { earlySupervisor } from "./early-supervisor.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const start = Date.UTC(2026, 11, 30),
	launch = start - 1800000,
	cron = "30 23 29 12 *";
const failure = { status: "FAILED", alive: false, stop: true };
const result = (status) => ({ status, confirmed: true });
class Base {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
function fixture() {
	let at = launch,
		supervisor;
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	const worker = crypto.randomUUID(),
		control = crypto.randomUUID();
	const rows = new Map();
	const key = (kind) => earlyMailboxKey(worker, control, kind);
	function put(kind, bytes = new Uint8Array([1, 2])) {
		const row = {
			key: key(kind),
			bytes,
			size: bytes.length,
			etag: "etag",
			version: crypto.randomUUID(),
		};
		rows.set(row.key, row);
		return row;
	}
	const bucket = {
		async head(k) {
			return rows.get(k) ?? null;
		},
		async get(k) {
			const r = rows.get(k);
			return r ? { ...r, body: new Response(r.bytes).body } : null;
		},
		async put(k, bytes, options) {
			if (
				k !== key("CHALLENGE") ||
				rows.has(k) ||
				options.onlyIf.etagDoesNotMatch !== "*"
			)
				return null;
			return put("CHALLENGE", bytes);
		},
	};
	put("QUALIFIED");
	const { EarlySupervisor, ControlService } = earlySupervisor(
		Base,
		Base,
		() => at,
	);
	const owner = {
		identity: vi.fn(() => worker),
		challenge: vi.fn(() => ({
			...result("CHALLENGED"),
			challenge: "a".repeat(64),
			startAt: start,
		})),
		arm: vi.fn(() => result("RUNNING")),
		pilotStop: vi.fn(() => result("STOPPED")),
		pilotObserve: vi.fn(() => result("RUNNING")),
		pilotPulse: vi.fn(async ({ id }) => {
			const ack = await service.alert({
				id: crypto.randomUUID(),
				status: "HEALTHY",
				at,
			});
			return { id, ackAt: ack.ackAt };
		}),
	};
	const ns = (get) => ({ idFromName: (name) => name, get });
	const qual = {
		inspect: vi.fn(() => ({ status: "STOPPED", alive: false, stop: false })),
	};
	const env = {
		CONTROL: ns(() => qual),
		OWNER: owner,
		MAILBOX: bucket,
		VERSION: { id: control },
		PROBE_AT: launch - 7200000,
		SUPERVISOR: ns(() => supervisor),
	};
	const service = new ControlService({}, env);
	function reopen() {
		supervisor = new EarlySupervisor(
			{ storage, id: "P2.1z10a-supervisor" },
			env,
		);
		return supervisor;
	}
	reopen();
	const tick = (scheduledTime = launch, pattern = cron) =>
		service.scheduled({ scheduledTime, cron: pattern, noRetry() {} });
	const wake = async (t = at + 10000) => {
		at = t;
		await supervisor.alarm();
	};
	async function ready() {
		await tick();
		put("ARM");
		while (at < start - 300000) await wake(at + 50000);
		expect(owner.arm).not.toHaveBeenCalled();
	}
	return {
		storage,
		owner,
		env,
		qual,
		service,
		tick,
		wake,
		ready,
		reopen,
		put,
		rows,
		key,
		bucket,
		alarm: () => storage.getAlarm(),
		set: (t) => {
			at = t;
		},
		now: () => at,
	};
}

it("V5: rejects HTTP and non-exact, stale, future or wrong-year schedules without an operational effect", async () => {
	const f = fixture();
	expect(f.service.fetch().status).toBe(403);
	expect(f.reopen().fetch().status).toBe(403);
	for (const [stamp, pattern] of [
		[launch - 60000, cron],
		[launch + 1, cron],
		[launch, "* * * * *"],
		[launch + 86400000, "30 23 30 12 *"],
	])
		await f.tick(stamp, pattern);
	f.set(launch + 60000);
	await f.tick();
	f.set(Date.UTC(2027, 11, 29, 23, 30));
	await f.tick(f.now());
	expect(f.owner.identity).not.toHaveBeenCalled();
	expect(await f.service.supervisorInspect()).toEqual({
		status: "LOCKED",
		alive: false,
		stop: false,
	});
});
it("V5: requires current qualification closure, owner plan and actual version metadata", async () => {
	for (const change of [
		(f) =>
			f.qual.inspect.mockReturnValue({
				status: "RUNNING",
				alive: true,
				stop: false,
			}),
		(f) => {
			f.env.VERSION = {};
		},
		(f) => f.owner.identity.mockReturnValue(f.env.VERSION.id),
		(f) =>
			f.owner.challenge.mockReturnValue({
				...result("CHALLENGED"),
				challenge: "a".repeat(64),
				startAt: start + 86400000,
			}),
		(f) => f.rows.clear(),
		(f) => f.put("STOP"),
	]) {
		const f = fixture();
		change(f);
		await f.tick();
		expect(f.rows.has(f.key("CHALLENGE"))).toBe(false);
		expect(f.owner.arm).not.toHaveBeenCalled();
		expect(await f.alarm()).toBeNull();
	}
});
it("V5: one challenge, no early arm, live alerts across SQLite reopen, no duplicate alarms, terminal verified closure", async () => {
	const f = fixture();
	await Promise.all([f.tick(), f.tick()]);
	f.reopen();
	await f.ready();
	expect(f.owner.challenge).toHaveBeenCalledTimes(1);
	expect(await f.service.supervisorInspect()).toEqual({
		status: "PENDING",
		alive: true,
		stop: false,
	});
	await Promise.all([f.wake(), f.wake(f.now())]);
	expect(f.owner.arm).toHaveBeenCalledExactlyOnceWith(
		new Uint8Array([1, 2]),
		f.env.VERSION.id,
	);
	expect(f.owner.pilotPulse).toHaveBeenCalledTimes(1);
	f.reopen();
	await f.wake();
	expect(await f.service.supervisorInspect()).toEqual({
		status: "RUNNING",
		alive: true,
		stop: false,
	});
	while (f.now() < start + 86460000) await f.wake(f.now() + 50000);
	f.owner.pilotObserve.mockReturnValue(result("COMPLETE"));
	await f.wake();
	await f.wake();
	expect(await f.service.supervisorInspect()).toEqual({
		status: "COMPLETE",
		alive: false,
		stop: false,
	});
	expect(await f.alarm()).toBeNull();
	expect(f.owner.pilotStop).not.toHaveBeenCalled();
}, 15000);
it.each([
	"QUALIFIED",
	"CHALLENGE",
	"ARM",
	"STOP",
	"OFFLINE",
	"VERSION",
	"OWNER",
	"EXPIRED",
	"INCOMPLETE",
])(
	"V5: %s change stops before a second pulse, without a residual alarm",
	async (mode) => {
		const f = fixture();
		await f.ready();
		await f.wake();
		f.reopen();
		if (mode === "OFFLINE")
			f.bucket.head = async () => {
				throw Error("private");
			};
		else if (mode === "VERSION") f.env.VERSION.id = crypto.randomUUID();
		else if (mode === "OWNER")
			f.owner.identity.mockReturnValue(crypto.randomUUID());
		else if (mode === "INCOMPLETE")
			f.owner.pilotObserve.mockReturnValue(result("COMPLETE"));
		else if (mode !== "EXPIRED") f.put(mode, f.rows.get(f.key(mode))?.bytes);
		await f.wake(f.now() + (mode === "EXPIRED" ? 60000 : 10000));
		await f.wake();
		expect(f.owner.pilotPulse).toHaveBeenCalledTimes(1);
		expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
		expect(await f.service.supervisorInspect()).toEqual(failure);
		expect(await f.alarm()).toBeNull();
	},
);
it.each(["ABSENT", "FOREIGN", "REPLAY", "LATE", "FUTURE", "EXTRA"])(
	"V5: %s ACK cannot renew the watch",
	async (mode) => {
		const f = fixture();
		await f.ready();
		const repeated = crypto.randomUUID();
		f.owner.pilotPulse.mockImplementation(async ({ id, at }) => {
			if (mode !== "ABSENT")
				await f.service.alert({
					id: repeated,
					status: "WAITING",
					at,
					...(mode === "EXTRA" ? { count: 1 } : {}),
				});
			if (mode === "LATE") f.set(at + 2000);
			return {
				id: mode === "FOREIGN" ? crypto.randomUUID() : id,
				ackAt: mode === "FUTURE" ? at + 1 : at,
			};
		});
		await f.wake();
		await f.wake();
		expect(await f.service.supervisorInspect()).toEqual(failure);
		expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
		expect(await f.alarm()).toBeNull();
	},
);
it("V5: independent STOP interrupts an in-flight pulse and its late reply cannot mint a new alarm", async () => {
	const f = fixture();
	await f.ready();
	const started = Promise.withResolvers(),
		pending = Promise.withResolvers();
	f.owner.pilotPulse.mockImplementationOnce((message) => {
		started.resolve(message);
		return pending.promise;
	});
	const turn = f.wake();
	const { id, at } = await started.promise;
	expect(await f.service.supervisorStop()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	pending.resolve({ id, ackAt: at });
	await turn;
	await f.wake();
	expect(await f.alarm()).toBeNull();
	expect(await f.service.supervisorInspect()).toEqual(failure);
});
it("V5: a durable STOP before launch or a broken supervisor binding cannot be bypassed", async () => {
	const f = fixture();
	await f.service.supervisorStop();
	f.reopen();
	await f.tick();
	expect(f.owner.identity).not.toHaveBeenCalled();
	f.env.SUPERVISOR.get = () => {
		throw Error("private");
	};
	expect(await f.service.supervisorStop()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(2);
});

it("V5: missing alarm detected on inspection revokes the pilot even after reopen", async () => {
	const f = fixture();
	await f.ready();
	await f.wake();
	await f.storage.deleteAlarm();
	f.reopen();
	expect(await f.service.supervisorInspect()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	await f.wake();
	expect(f.owner.pilotPulse).toHaveBeenCalledTimes(1);
});
it("V5: a pinned packet alone never reports RUNNING; STOP arriving during the first ACK prevents another wake", async () => {
	const f = fixture();
	await f.ready();
	let seen;
	f.owner.pilotPulse.mockImplementationOnce(async ({ id, at }) => {
		seen = await f.service.supervisorInspect();
		const { ackAt } = await f.service.alert({
			id: crypto.randomUUID(),
			at,
			status: "HEALTHY",
		});
		f.put("STOP");
		return { id, ackAt };
	});
	await f.wake();
	expect(seen.status).toBe("PENDING");
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	expect(await f.alarm()).toBeNull();
});
