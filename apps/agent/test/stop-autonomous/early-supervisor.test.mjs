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
		pilotPulse: vi.fn(({ pulse }) =>
			service.alert({ pulse, id: crypto.randomUUID(), status: "HEALTHY" }),
		),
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
it.each([
	"ABSENT",
	"FOREIGN",
	"REPLAY",
	"LATE",
	"CLOCK_BACK",
	"EXTRA",
	"CROSS",
	"OLD",
	"INVALID_STATUS",
	"SAME",
	"RECEIPT",
	"ACK_EXTRA",
	"LOST",
	"REPEATED_RECEIPT",
	"REENTRANT",
])("H1: %s alert or ACK cannot renew the watch", async (mode) => {
	const f = fixture();
	await f.ready();
	const repeated = crypto.randomUUID();
	let prior;
	f.owner.pilotPulse.mockImplementation(async ({ pulse }) => {
		const id =
			mode === "REPLAY"
				? repeated
				: mode === "SAME"
					? pulse
					: crypto.randomUUID();
		if (mode === "ABSENT") return { pulse, id, receipt: crypto.randomUUID() };
		const message = {
			pulse: mode === "CROSS" ? crypto.randomUUID() : pulse,
			id,
			status: mode === "INVALID_STATUS" ? "STOPPED" : "WAITING",
			...(mode === "EXTRA" ? { count: 1 } : {}),
			...(mode === "OLD" ? { at: f.now() } : {}),
		};
		if (mode === "REENTRANT")
			return (
				await Promise.all([f.service.alert(message), f.service.alert(message)])
			)[0];
		const ack = await f.service.alert(message);
		if (mode === "LOST") throw Error("LOST");
		if (mode === "LATE") f.set(f.now() + 2000);
		if (mode === "CLOCK_BACK") f.set(f.now() - 1);
		if (mode === "FOREIGN") return { ...ack, id: crypto.randomUUID() };
		if (mode === "RECEIPT") return { ...ack, receipt: crypto.randomUUID() };
		if (mode === "ACK_EXTRA") return { ...ack, ackAt: f.now() };
		if (mode === "REPEATED_RECEIPT" && prior)
			return { ...ack, receipt: prior.receipt };
		prior = ack;
		return ack;
	});
	await f.wake();
	if (["REPLAY", "REPEATED_RECEIPT"].includes(mode)) {
		expect((await f.service.supervisorInspect()).status).toBe("RUNNING");
		f.reopen();
	}
	await f.wake();
	expect(await f.service.supervisorInspect()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	expect(await f.alarm()).toBeNull();
});
it.each([1999, 2000])(
	"H1: supervisor includes durable alarm installation in %i ms",
	async (age) => {
		const f = fixture();
		await f.ready();
		const send = f.now() + 10000;
		const sync = f.storage.sync.bind(f.storage);
		let injected = false;
		f.storage.sync = async () => {
			await sync();
			if (!injected && (await f.alarm()) === send + 10000) {
				injected = true;
				f.set(send + age);
			}
		};
		await f.wake(send);
		expect(injected).toBe(true);
		expect((await f.service.supervisorInspect()).status).toBe(
			age === 1999 ? "RUNNING" : "FAILED",
		);
		expect(await f.alarm()).toBe(age === 1999 ? send + 10000 : null);
		expect(f.owner.pilotStop).toHaveBeenCalledTimes(age === 1999 ? 0 : 1);
	},
);
it.each([
	"alert",
	"ack",
	"mutated alert",
	"mutated ack",
	"old deadline",
	"reopen",
	"stop",
])("H1: supervisor vetoes %s at the persistence boundary", async (fault) => {
	const f = fixture();
	await f.ready();
	const start = f.now();
	let triggered = false;
	const sync = f.storage.sync.bind(f.storage);
	f.storage.sync = async () => {
		await sync();
		if (triggered) return;
		const [link] = f.storage.sql
			.exec("SELECT confirmed FROM early_alert")
			.toArray();
		if (!link || fault.endsWith("ack") !== (link.confirmed !== null)) return;
		triggered = true;
		if (fault.startsWith("mutated"))
			f.storage.sql.exec(
				"UPDATE early_alert SET receipt=?",
				crypto.randomUUID(),
			);
		else if (fault === "old deadline") f.set(start + 60000);
		else if (fault === "reopen") await f.reopen().inspect();
		else if (fault === "stop") await f.service.supervisorStop();
		else throw Error("LOST");
	};
	await f.wake(start + (fault === "old deadline" ? 59000 : 10000));
	expect(triggered).toBe(true);
	f.reopen();
	expect(await f.service.supervisorInspect()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	expect(await f.alarm()).toBeNull();
});
it("H1: delayed alarm installation after STOP is erased, never a successful renewal", async () => {
	const f = fixture();
	await f.ready();
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers(),
		done = Promise.withResolvers();
	const target = f.now() + 20000;
	const set = f.storage.setAlarm.bind(f.storage);
	f.storage.setAlarm = async (at) => {
		if (at === target) {
			entered.resolve();
			await release.promise;
		}
		await set(at);
	};
	const clear = f.storage.deleteAlarm.bind(f.storage);
	let deletes = 0;
	f.storage.deleteAlarm = async () => {
		await clear();
		if (++deletes === 2) done.resolve();
	};
	const wake = f.wake();
	try {
		await entered.promise;
		expect(await f.service.supervisorStop()).toEqual(failure);
	} finally {
		release.resolve();
	}
	await Promise.all([done.promise, wake]);
	expect(await f.alarm()).toBeNull();
	expect(await f.service.supervisorInspect()).toEqual(failure);
});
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
	const { pulse } = await started.promise;
	expect(await f.service.supervisorStop()).toEqual(failure);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	pending.resolve({
		pulse,
		id: crypto.randomUUID(),
		receipt: crypto.randomUUID(),
	});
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
	const seen = [];
	f.owner.pilotPulse.mockImplementationOnce(async ({ pulse }) => {
		seen.push((await f.service.supervisorInspect()).status);
		const reply = await f.service.alert({
			pulse,
			id: crypto.randomUUID(),
			status: "HEALTHY",
		});
		seen.push((await f.service.supervisorInspect()).status);
		f.put("STOP");
		return reply;
	});
	await f.wake();
	expect(seen).toEqual(["PENDING", "PENDING"]);
	expect(f.owner.pilotStop).toHaveBeenCalledTimes(1);
	expect(await f.alarm()).toBeNull();
});
