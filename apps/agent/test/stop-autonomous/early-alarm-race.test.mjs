import { randomUUID } from "node:crypto";
import { setImmediate as flush } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import {
	prepareEarlyPulse,
	prepareMessage,
	sendEarlyPulse,
} from "./early-pulse-client-fixture.mjs";
import { earlyQualification } from "./early-qualification.mjs";
import { earlyOwner } from "./early-worker.mjs";
import { createJournalStorage } from "./journal-node.mjs";

// Only the economic work is replaced. Use the actual owner, queue, SQLite row
// and alarm port; no blockConcurrencyWhile unless the test explicitly asks.
vi.mock("./early-qualification.mjs", () => ({ earlyQualification: vi.fn() }));
const probe = Date.UTC(2026, 11, 29, 1, 7);
const failed = { status: "FAILED", confirmed: false },
	running = { status: "RUNNING", confirmed: true };
function fixture(gated = false) {
	const ticket = { opening: randomUUID(), controller: randomUUID(), probe };
	const storage = createJournalStorage();
	onTestFinished(storage.close);
	storage.sql.databaseSize = 4096;
	const row = () => storage.sql.exec("SELECT * FROM early_owner").toArray()[0];
	const env = {
		VERSION: { id: randomUUID() },
		IMAGE:
			"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f",
		PROBE_AT: probe,
		OWNER: { idFromName: (v) => v },
	};
	const ctx = { id: "P2.1z10-v1-qualification", storage };
	let at = probe,
		stopped = true,
		locked = false;
	if (gated)
		ctx.blockConcurrencyWhile = vi.fn(async (run) => {
			locked = true;
			try {
				return await run();
			} finally {
				locked = false;
			}
		});
	const outside = [];
	const step = vi.fn(async () => {
		outside.push(locked);
		return "RUNNING";
	});
	const close = vi.fn(async () => {});
	const openEngines = vi.fn(async () => {
		outside.push(locked);
		stopped = false;
		return { close };
	});
	const destroy = vi.fn(async () => {
		stopped = true;
	});
	const refuse = vi.fn();
	earlyQualification.mockReturnValue({ step, stop: async () => "COMPLETE" });
	class Base {
		constructor(ctx, env) {
			this.ctx = ctx;
			this.env = env;
		}
	}
	const { AutonomousOwner } = earlyOwner(
		Base,
		Base,
		() => at,
		() => ({
			storage,
			box: { openEngines, destroy, stopped: () => stopped },
			refuse,
		}),
	);
	const load = () => new AutonomousOwner(ctx, env),
		owner = load();
	const readbacks = [];
	const original = storage.getAlarm;
	storage.getAlarm = async () => {
		const due = await original();
		readbacks.push([row()?.phase, due]);
		return due;
	};
	function pause(method, phase) {
		const enter = Promise.withResolvers(),
			release = Promise.withResolvers();
		const port = storage[method];
		storage[method] = async (...args) => {
			if (row()?.phase === phase) {
				storage[method] = port;
				enter.resolve();
				await release.promise;
			}
			return port(...args);
		};
		return { entered: enter.promise, resume: release.resolve };
	}
	async function queue(last = false) {
		expect(await owner.qualify(ticket)).toEqual(running);
		if (last) {
			storage.sql.exec("UPDATE early_owner SET steps=287");
			step.mockResolvedValue("SEALED");
		}
		await sendEarlyPulse(owner);
		at++;
	}
	async function veto(code, count = 0) {
		expect(refuse.mock.calls[0]).toEqual([code]);
		expect(row()).toMatchObject({ phase: "FAILED", due: 0 });
		expect(await owner.observe()).toEqual(failed);
		expect(await load().qualify(ticket)).toEqual(failed);
		await owner.alarm();
		expect(await owner.pulse(prepareMessage())).toEqual(failed);
		expect(await original()).toBeNull();
		expect(step).toHaveBeenCalledTimes(count);
		expect(destroy).toHaveBeenCalledOnce();
	}
	return {
		storage,
		owner,
		env,
		ctx,
		ticket,
		load,
		row,
		readbacks,
		pause,
		queue,
		veto,
		step,
		close,
		openEngines,
		outside,
		refuse,
		set: (ms) => {
			at = probe + ms;
		},
	};
}

it("V6-F1: opening must survive WAIT sync before admission", async () => {
	const f = fixture(),
		gate = f.pause("sync", "WAIT");
	const accepted = f.owner.qualify(f.ticket);
	await gate.entered;
	expect(f.row()).toMatchObject({ ...f.ticket, closing: "", phase: "WAIT" });
	f.storage.sql.exec("UPDATE early_owner SET opening=?", randomUUID());
	gate.resume();
	expect(await accepted).toEqual(failed);
	await f.veto("ALARM_COMMIT");
});

it("V6-F1: concurrent STOP, lost reply and cold retries return exactly one durable receipt", async () => {
	const f = fixture();
	await f.queue(true);
	await f.owner.alarm();
	const ack = await sendEarlyPulse(f.owner);
	const gate = f.pause("sync", "STOPPED");
	const first = f.owner.stop();
	await gate.entered;
	const second = f.owner.stop();
	expect(await f.owner.observe()).toStrictEqual(failed);
	const closed = f.row();
	expect(closed).toMatchObject({
		...f.ticket,
		phase: "STOPPED",
		pulse: ack.id,
		closing: expect.stringMatching(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		),
	});
	expect(
		new Set([
			closed.opening,
			closed.controller,
			closed.version,
			closed.pulse,
			closed.closing,
		]).size,
	).toBe(5);
	const projected = { status: "STOPPED", confirmed: true },
		receipt = {
			...projected,
			opening: f.ticket.opening,
			owner: f.env.VERSION.id,
			pulse: ack.id,
			closing: closed.closing,
		};
	gate.resume();
	expect(await Promise.all([first, second])).toStrictEqual([receipt, receipt]);
	f.set(1800000);
	for (const owner of [f.owner, f.load()]) {
		expect(await owner.stop()).toStrictEqual(receipt);
		expect(await owner.observe()).toStrictEqual(projected);
		expect(
			await owner.qualify({ ...f.ticket, opening: randomUUID() }),
		).toStrictEqual(failed);
		expect(await owner.qualify(f.ticket)).toStrictEqual(projected);
		expect(await owner.stop()).toStrictEqual(receipt);
	}
	expect(f.row()).toEqual(closed);
	expect(f.close).toHaveBeenCalledOnce();
	expect(f.step).toHaveBeenCalledOnce();
});

it.each([
	"opening",
	"controller",
	"version",
	"pulse",
	"closing",
	"finished",
	"expiration",
	"regression",
])("V6-F1: final sync cannot confirm %s drift", async (kind) => {
	const f = fixture();
	await f.queue(true);
	await f.owner.alarm();
	f.set(100);
	const gate = f.pause("sync", "STOPPED"),
		stop = f.owner.stop();
	await gate.entered;
	if (kind === "expiration") f.set(60000);
	else if (kind === "regression") f.set(99);
	else
		f.storage.sql.exec(
			`UPDATE early_owner SET ${kind}=?`,
			kind === "finished" ? probe + 99 : randomUUID(),
		);
	gate.resume();
	expect(await stop).toStrictEqual(failed);
	expect(f.row()).toMatchObject({ closing: "", finished: 0 });
	await f.veto("UNCERTAIN", 1);
});

it.each([
	"closing=opening",
	"controller=version",
	"pulse=opening",
	"opening=controller",
	"closing=''",
	"stamp=started-1",
	"finished=stamp+60000",
	"due=1",
	"version",
	"alarm",
])(
	"V6-F1: warm and cold projections reject corrupted STOPPED: %s",
	async (change) => {
		const f = fixture();
		await f.queue(true);
		await f.owner.alarm();
		expect((await f.owner.stop()).confirmed).toBe(true);
		if (change === "version")
			f.storage.sql.exec("UPDATE early_owner SET version=?", randomUUID());
		else if (change === "alarm") await f.storage.setAlarm(probe + 100);
		else f.storage.sql.exec(`UPDATE early_owner SET ${change}`);
		const row = f.row();
		for (const owner of [f.owner, f.load()]) {
			expect(await owner.observe()).toStrictEqual(failed);
			expect(await owner.stop()).toStrictEqual(failed);
		}
		expect(f.row()).toEqual(row);
		expect(f.close).toHaveBeenCalledOnce();
	},
);

it.each(["cleanup", "version", "expiry"])(
	"V6-F1: no receipt on %s drift during alarm verification",
	async (kind) => {
		const f = fixture();
		await f.queue(true);
		await f.owner.alarm();
		f.set(100);
		const gate = f.pause("getAlarm", kind === "cleanup" ? "FAILED" : "STOPPED");
		const stop = f.owner.stop();
		await gate.entered;
		if (kind === "version")
			f.storage.sql.exec("UPDATE early_owner SET version=?", randomUUID());
		else f.set(kind === "cleanup" ? 99 : 60000);
		gate.resume();
		expect(await stop).toStrictEqual(failed);
		expect(f.row().closing).toBe("");
		await f.veto("UNCERTAIN", 1);
	},
);

it.each(["PREPARE", "CONFIRM"])(
	"V6-F1: STOP during pending %s never binds an unacknowledged pulse",
	async (stage) => {
		const f = fixture();
		await f.queue(true);
		await f.owner.alarm();
		const confirm = await prepareEarlyPulse(f.owner);
		const gate = f.pause("sync", "STOP_READY");
		const pending = stage === "CONFIRM" ? f.owner.pulse(confirm) : null;
		if (pending) await gate.entered;
		expect(await f.owner.stop()).toEqual(failed);
		gate.resume();
		expect(await (pending ?? f.owner.pulse(confirm))).toEqual(failed);
		expect(f.row().closing).toBe("");
		await f.veto("STOP", 1);
	},
);

it.each(["QUEUED", "BUSY", "final BUSY"])(
	"V6-E1: a challenge from %s cannot credit another step after completion",
	async (phase) => {
		const f = fixture(),
			last = phase === "final BUSY";
		await f.queue(last);
		const started = Promise.withResolvers(),
			release = Promise.withResolvers();
		f.step.mockImplementationOnce(() => {
			started.resolve();
			return release.promise;
		});
		const queued = phase === "QUEUED";
		const work = queued ? null : f.owner.alarm();
		if (work) await started.promise;
		f.set(30);
		const before = f.row(),
			alarm = await f.storage.getAlarm();
		expect(before.phase).toBe(queued ? "QUEUED" : "BUSY");
		const confirm = await prepareEarlyPulse(f.owner);
		expect(f.row()).toEqual(before);
		expect(await f.storage.getAlarm()).toBe(alarm);
		const progress = work ?? f.owner.alarm();
		await started.promise;
		release.resolve(last ? "SEALED" : "RUNNING");
		await progress;
		f.set(100);
		expect(await f.owner.pulse(confirm)).toStrictEqual({
			...confirm,
			type: "ACK",
		});
		expect(f.row()).toMatchObject({
			phase: last ? "STOP_READY" : "WAIT",
			steps: last ? 288 : 1,
			pulse: confirm.id,
		});
		if (last) {
			expect(f.row()).toMatchObject({ stamp: probe + 100, due: probe + 60000 });
			expect(await f.storage.getAlarm()).toBe(probe + 60000);
		}
		await f.owner.alarm();
		expect(f.step).toHaveBeenCalledOnce();
		expect(f.refuse).not.toHaveBeenCalled();
	},
);

it.each([99, 100, 59999, 60000])(
	"V6-F1: a final ACK at +100 ms cannot extend STOP_READY or allow clock regression at +%i ms",
	async (offset) => {
		const f = fixture();
		await f.queue(true);
		await f.owner.alarm();
		f.set(100);
		const ack = await sendEarlyPulse(f.owner);
		expect(await f.storage.getAlarm()).toBe(probe + 60000);
		f.set(offset);
		const result = await f.owner.stop();
		if (offset < 100 || offset >= 60000) {
			expect(result).toStrictEqual(failed);
			expect(f.row().phase).toBe("FAILED");
		} else {
			expect(result).toMatchObject({ status: "STOPPED", pulse: ack.id });
			expect(f.row()).toMatchObject({
				stamp: probe + 100,
				finished: probe + offset,
			});
		}
	},
);

it.each([1999, 2000, -1])(
	"V6-E1: local challenge age %i ms before CONFIRM; PREPARE alone grants no time or work",
	async (age) => {
		const f = fixture();
		await f.owner.qualify(f.ticket);
		f.set(100);
		const before = f.row();
		const confirm = await prepareEarlyPulse(f.owner);
		expect(f.row()).toEqual(before);
		expect(await f.storage.getAlarm()).toBe(probe + 60000);
		f.set(100 + age);
		const response = await f.owner.pulse(confirm);
		if (age === 1999) {
			expect(response).toStrictEqual({ ...confirm, type: "ACK" });
			expect(f.row()).toMatchObject({
				phase: "QUEUED",
				stamp: probe + 2099,
				due: probe + 2100,
			});
		} else {
			expect(response).toEqual(failed);
			await f.veto(age === 2000 ? "PULSE_EXPIRED" : "PULSE_CLOCK");
		}
	},
);

it.each([
	"legacy",
	"extra",
	"uuid",
	"nonce-format",
	"id",
	"nonce",
	"overlap",
	"eviction",
	"stop",
	"lost-ack",
])("V6-E1: %s cannot establish or restore a reservation", async (kind) => {
	const f = fixture();
	await f.owner.qualify(f.ticket);
	const invalid = {
		legacy: { id: randomUUID(), at: probe },
		extra: { ...prepareMessage(), at: probe },
		uuid: { ...prepareMessage(), id: "f51668ea-595c-53c6-bf86-d06f00000001" },
	};
	if (Object.hasOwn(invalid, kind)) {
		expect(await f.owner.pulse(invalid[kind])).toEqual(failed);
		await f.veto("PULSE_FORMAT");
		return;
	}
	const confirm = await prepareEarlyPulse(f.owner);
	if (kind === "stop") expect(await f.owner.stop()).toEqual(failed);
	if (kind === "lost-ack") {
		await f.owner.pulse(confirm);
		expect(f.row()).toMatchObject({ phase: "QUEUED", pulse: confirm.id });
	}
	if (kind === "nonce-format") confirm.nonce = "invalid";
	if (kind === "id" || kind === "nonce") confirm[kind] = randomUUID();
	const target = kind === "eviction" ? f.load() : f.owner;
	expect(
		await target.pulse(kind === "overlap" ? prepareMessage() : confirm),
	).toEqual(failed);
	const reasons = {
		stop: "STOP",
		"nonce-format": "PULSE_FORMAT",
		id: "PULSE_IDENTITY",
	};
	await f.veto(reasons[kind] ?? "PULSE_CHALLENGE");
});

it("V6-E1: STOP preempts PREPARE queued behind an unconfirmed alarm", async () => {
	const f = fixture();
	const gate = f.pause("sync", "WAIT");
	const work = f.owner.qualify(f.ticket);
	await gate.entered;
	const challenge = f.owner.pulse(prepareMessage());
	expect(await f.owner.stop()).toEqual(failed);
	gate.resume();
	expect(await work).toEqual(failed);
	expect(await challenge).toEqual(failed);
	await f.veto("STOP");
});

it("V6-E1: a duplicate CONFIRM during sync revokes both calls", async () => {
	const f = fixture();
	await f.owner.qualify(f.ticket);
	const confirm = await prepareEarlyPulse(f.owner);
	const gate = f.pause("sync", "QUEUED");
	const first = f.owner.pulse(confirm);
	await gate.entered;
	const second = f.owner.pulse({ ...confirm });
	await flush();
	gate.resume();
	expect(await Promise.all([first, second])).toEqual([failed, failed]);
	await f.veto("PULSE_CHALLENGE");
});

it("V6-E1: no extension past the prior watchdog even with a fresh challenge", async () => {
	const f = fixture();
	await f.owner.qualify(f.ticket);
	f.set(59999);
	const confirm = await prepareEarlyPulse(f.owner);
	f.set(60000);
	expect(await f.owner.pulse(confirm)).toEqual(failed);
	await f.veto("PULSE_EXPIRED");
});

it("V6-E1: 1800 prepared ids is a hard limit, never an eviction policy", async () => {
	const f = fixture();
	await f.owner.qualify(f.ticket);
	for (let i = 0; i < 1800; i++) await sendEarlyPulse(f.owner);
	expect(f.row().phase).toBe("QUEUED");
	expect(await f.owner.pulse(prepareMessage())).toEqual(failed);
	await f.veto("PULSE_IDENTITY");
});

it("V6-E1: reject a prepared id after later challenges and complete steps", async () => {
	const f = fixture();
	await f.owner.qualify(f.ticket);
	const seen = new Set();
	let first;
	for (let n = 0; n < 5; n++) {
		f.set(n * 100);
		const ack = await sendEarlyPulse(f.owner);
		first ??= ack.id;
		seen.add(ack.nonce);
		f.set(n * 100 + 1);
		await f.owner.alarm();
	}
	expect(seen.size).toBe(5);
	expect(f.row().steps).toBe(5);
	expect(await f.owner.pulse({ type: "PREPARE", id: first })).toEqual(failed);
	await f.veto("PULSE_IDENTITY", 5);
});

it.each(["pulse first", "alarm first"])(
	"V6-R1: +3ms, release sync gates %s; only a confirmed QUEUED can become BUSY",
	async (order) => {
		const f = fixture();
		expect(await f.owner.qualify(f.ticket)).toEqual(running);
		const busy = f.pause("sync", "BUSY"),
			queued = f.pause("sync", "QUEUED");
		const m = await prepareEarlyPulse(f.owner),
			pulse = f.owner.pulse(m);
		await queued.entered;
		f.set(3);
		const alarm = f.owner.alarm();
		if (order === "alarm first") busy.resume();
		await flush();
		expect(f.row().phase).toBe("QUEUED");
		expect(f.step).not.toHaveBeenCalled();
		queued.resume();
		expect(await pulse).toEqual({ ...m, type: "ACK" });
		await busy.entered;
		if (order === "pulse first") {
			expect(f.step).not.toHaveBeenCalled();
			busy.resume();
		}
		await alarm;
		expect(f.readbacks).toEqual([
			["WAIT", probe + 60000],
			["QUEUED", probe + 1],
			["BUSY", probe + 120003],
			["WAIT", probe + 60000],
		]);
		expect(f.row()).toMatchObject({ phase: "WAIT", steps: 1 });
		expect(f.step).toHaveBeenCalledOnce();
		expect(f.refuse).not.toHaveBeenCalled();
	},
);

it("V6-R1: initial WAIT fences a pulse, early and duplicate alarms cannot consume another step", async () => {
	const f = fixture();
	const gate = f.pause("getAlarm", "WAIT");
	const start = f.owner.qualify(f.ticket);
	await gate.entered;
	const pulse = sendEarlyPulse(f.owner);
	await flush();
	expect(f.row().phase).toBe("WAIT");
	gate.resume();
	expect(await start).toEqual(running);
	await pulse;
	await f.owner.alarm();
	expect(f.step).not.toHaveBeenCalled();
	expect(await f.storage.getAlarm()).toBe(probe + 1);
	f.set(1);
	await Promise.all([f.owner.alarm(), f.owner.alarm()]);
	expect(f.step).toHaveBeenCalledOnce();
	expect(f.row().steps).toBe(1);
});

it.each([1999, 2000])(
	"V6-R1: ACK after %i ms includes the suspended readback",
	async (ms) => {
		const f = fixture();
		await f.owner.qualify(f.ticket);
		const gate = f.pause("getAlarm", "QUEUED");
		const m = await prepareEarlyPulse(f.owner),
			pulse = f.owner.pulse(m);
		await gate.entered;
		f.set(ms);
		const alarm = f.owner.alarm();
		gate.resume();
		expect(await pulse).toEqual(ms === 1999 ? { ...m, type: "ACK" } : failed);
		await alarm;
		if (ms === 2000) await f.veto("PULSE_EXPIRED");
		else expect(f.step).toHaveBeenCalledOnce();
	},
);

it.each(["missing", "replaced", "identity", "phase", "pulse", "stamp"])(
	"V6-R1: no ACK on %s evidence, even with an alarm waiting",
	async (kind) => {
		const f = fixture();
		await f.owner.qualify(f.ticket);
		const gate = f.pause("sync", "QUEUED");
		const pulse = f.owner.pulse(await prepareEarlyPulse(f.owner));
		await gate.entered;
		f.set(3);
		const alarm = f.owner.alarm();
		if (kind === "missing") await f.storage.deleteAlarm();
		if (kind === "replaced") await f.storage.setAlarm(probe + 120003);
		if (kind === "identity") f.env.VERSION.id = randomUUID();
		if (kind === "phase")
			f.storage.sql.exec("UPDATE early_owner SET phase='WAIT'");
		if (kind === "pulse")
			f.storage.sql.exec("UPDATE early_owner SET pulse=?", randomUUID());
		if (kind === "stamp")
			f.storage.sql.exec("UPDATE early_owner SET stamp=stamp+1");
		gate.resume();
		expect(await pulse).toEqual(failed);
		await alarm;
		await f.veto(
			["missing", "replaced"].includes(kind) ? "ALARM_COMMIT" : "PULSE_CONFIRM",
		);
	},
);

it.each(["setAlarm", "sync", "getAlarm"])(
	"V6-R1: %s fails closed without leaking storage errors",
	async (method) => {
		const f = fixture();
		await f.owner.qualify(f.ticket);
		vi.spyOn(f.storage, method).mockRejectedValueOnce(Error("private detail"));
		expect(await f.owner.pulse(await prepareEarlyPulse(f.owner))).toEqual(
			failed,
		);
		await f.veto("ALARM_COMMIT");
	},
);

for (const phase of ["initial", "QUEUED", "BUSY", "WAIT", "STOP_READY"]) {
	it.each(["setAlarm", "sync", "getAlarm"])(
		`V6-R1: STOP preempts ${phase} %s including late writes`,
		async (method) => {
			const f = fixture();
			if (phase === "QUEUED") await f.owner.qualify(f.ticket);
			else if (phase !== "initial") await f.queue(phase === "STOP_READY");
			const gate = f.pause(method, phase === "initial" ? "WAIT" : phase);
			const pending =
				phase === "initial"
					? f.owner.qualify(f.ticket)
					: phase === "QUEUED"
						? f.owner.pulse(await prepareEarlyPulse(f.owner))
						: f.owner.alarm();
			await gate.entered;
			const stop = f.owner.stop();
			expect(f.row().phase).toBe("FAILED");
			expect(await stop).toEqual(failed);
			gate.resume();
			const result = await pending;
			await flush();
			if (phase === "initial" || phase === "QUEUED")
				expect(result).toEqual(failed);
			await f.veto("STOP", ["WAIT", "STOP_READY"].includes(phase) ? 1 : 0);
		},
	);
}

it.each(["initial", "WAIT", "STOP_READY"])(
	"V6-R1: pending %s cannot be reported or superseded until readback",
	async (phase) => {
		const f = fixture(true);
		const initial = phase === "initial",
			last = phase === "STOP_READY";
		if (!initial) await f.queue(last);
		const gate = f.pause("getAlarm", initial ? "WAIT" : phase);
		const work = initial ? f.owner.qualify(f.ticket) : f.owner.alarm();
		await gate.entered;
		const report = vi.fn();
		const observations = Promise.all([
			f.owner.observe().then(report),
			f.owner.qualify(f.ticket).then(report),
		]);
		const ack = vi.fn(),
			pulse = sendEarlyPulse(f.owner).then(ack);
		await flush();
		expect(report).not.toHaveBeenCalled();
		expect(ack).not.toHaveBeenCalled();
		expect(f.row().phase).toBe(initial ? "WAIT" : phase);
		gate.resume();
		await Promise.all([observations, work, pulse]);
		const status = last ? { status: "STOP_READY", confirmed: true } : running;
		expect(report.mock.calls).toEqual([[status], [status]]);
		expect(ack).toHaveBeenCalledOnce();
		expect(f.ctx.blockConcurrencyWhile).toHaveBeenCalled();
		expect(f.outside).not.toContain(true);
		if (last) {
			expect(f.row()).toMatchObject({ steps: 288, due: probe + 60000 });
			expect(await f.owner.stop()).toStrictEqual({
				status: "STOPPED",
				confirmed: true,
				opening: f.ticket.opening,
				owner: f.env.VERSION.id,
				pulse: f.row().pulse,
				closing: f.row().closing,
			});
			expect(f.close).toHaveBeenCalledOnce();
			expect(await f.storage.getAlarm()).toBeNull();
		} else {
			expect(f.row().phase).toBe("QUEUED");
			expect(f.step).toHaveBeenCalledTimes(initial ? 0 : 1);
		}
	},
);

it.each(["finish", "stop"])(
	"V6-R1: computation outside the gate, no heartbeat credit on %s",
	async (end) => {
		const f = fixture(true);
		await f.queue();
		const started = Promise.withResolvers(),
			release = Promise.withResolvers();
		f.step.mockImplementationOnce(() => {
			started.resolve();
			return release.promise;
		});
		const work = f.owner.alarm();
		await started.promise;
		f.set(30);
		await f.owner.alarm();
		await sendEarlyPulse(f.owner);
		expect(await f.storage.getAlarm()).toBe(probe + 120001);
		if (end === "stop") expect(await f.owner.stop()).toEqual(failed);
		release.resolve("RUNNING");
		await work;
		await f.owner.alarm();
		if (end === "stop") await f.veto("STOP", 1);
		else {
			expect(f.row()).toMatchObject({
				phase: "WAIT",
				steps: 1,
				due: probe + 60030,
			});
			expect(f.step).toHaveBeenCalledOnce();
		}
	},
);

it("V6-R1: a reloaded terminal owner rejects a pulse even when its queue fails", async () => {
	const f = fixture();
	await f.queue();
	expect(await f.owner.stop()).toEqual(failed);
	const fresh = f.load();
	expect(await fresh.pulse(prepareMessage())).toEqual(failed);
	expect(await fresh.observe()).toEqual(failed);
	await f.veto("STOP");
});

it("V6-R1: a stalled commit expires, revokes its queued alarm and cleans the late write", async () => {
	vi.useFakeTimers();
	onTestFinished(() => vi.useRealTimers());
	const f = fixture();
	await f.owner.qualify(f.ticket);
	const gate = f.pause("setAlarm", "QUEUED");
	const pulse = f.owner.pulse(await prepareEarlyPulse(f.owner));
	await gate.entered;
	f.set(3);
	const alarm = f.owner.alarm();
	await vi.advanceTimersByTimeAsync(2000);
	expect(await pulse).toEqual(failed);
	await alarm;
	gate.resume();
	await flush();
	await f.veto("ALARM_COMMIT");
});

it("V6-R1: STOP interrupts fresh engine opening before STOP_READY", async () => {
	const f = fixture(true);
	await f.queue(true);
	const started = Promise.withResolvers(),
		release = Promise.withResolvers();
	f.openEngines.mockImplementationOnce((_, signal) => {
		started.resolve(signal);
		return release.promise;
	});
	const work = f.owner.alarm();
	const signal = await started.promise;
	expect(await f.owner.stop()).toEqual(failed);
	expect(signal.aborted).toBe(true);
	release.resolve({ close: f.close });
	await work;
	expect(f.row().steps).toBe(287);
	await f.veto("STOP", 1);
});

it("V6-R1: losing final sync must never expose an unconfirmed STOPPED", async () => {
	const f = fixture();
	await f.queue(true);
	await f.owner.alarm();
	expect(await f.owner.observe()).toEqual({
		status: "STOP_READY",
		confirmed: true,
	});
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers(),
		sync = f.storage.sync;
	f.storage.sync = async () => {
		if (f.row().phase === "STOPPED") {
			f.storage.sync = sync;
			entered.resolve();
			await release.promise;
			throw Error("private detail");
		}
		return sync();
	};
	const stop = f.owner.stop();
	await entered.promise;
	const report = vi.fn();
	const observed = f.owner.observe().then(report);
	await flush();
	expect(report).not.toHaveBeenCalledWith({
		status: "STOPPED",
		confirmed: true,
	});
	release.resolve();
	expect(await stop).toEqual(failed);
	await observed;
	expect(report).toHaveBeenCalledWith(failed);
	expect(await f.owner.stop()).toEqual(failed);
	await f.veto("UNCERTAIN", 1);
});

it.each(["evicted", "expired", "step"])(
	"V6-R1: %s never retries or restarts",
	async (kind) => {
		const f = fixture();
		await f.queue();
		if (kind === "expired") f.set(60000);
		if (kind === "step") f.step.mockRejectedValueOnce(Error("private detail"));
		await (kind === "evicted" ? f.load() : f.owner).alarm();
		await f.veto(
			kind === "step" ? "STEP" : "WATCH_LOST",
			kind === "step" ? 1 : 0,
		);
	},
);
