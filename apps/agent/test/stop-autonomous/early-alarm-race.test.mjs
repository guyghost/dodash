import { randomUUID } from "node:crypto";
import { setImmediate as flush } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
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
	const message = () => ({ id: randomUUID(), at });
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
		expect(await owner.qualify()).toEqual(running);
		if (last) {
			storage.sql.exec("UPDATE early_owner SET steps=287");
			step.mockResolvedValue("SEALED");
		}
		const m = message();
		expect(await owner.pulse(m)).toEqual({ id: m.id, ackAt: at });
		at++;
	}
	async function veto(code, count = 0) {
		expect(refuse.mock.calls[0]).toEqual([code]);
		expect(row()).toMatchObject({ phase: "FAILED", due: 0 });
		expect(await owner.observe()).toEqual(failed);
		expect(await load().qualify()).toEqual(failed);
		await owner.alarm();
		expect(await owner.pulse(message())).toEqual(failed);
		expect(await original()).toBeNull();
		expect(step).toHaveBeenCalledTimes(count);
		expect(destroy).toHaveBeenCalledOnce();
	}
	return {
		storage,
		owner,
		env,
		ctx,
		load,
		row,
		message,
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

it.each(["pulse first", "alarm first"])(
	"V6-R1: +3ms, release sync gates %s; only a confirmed QUEUED can become BUSY",
	async (order) => {
		const f = fixture();
		expect(await f.owner.qualify()).toEqual(running);
		const busy = f.pause("sync", "BUSY"),
			queued = f.pause("sync", "QUEUED");
		const m = f.message(),
			pulse = f.owner.pulse(m);
		await queued.entered;
		f.set(3);
		const alarm = f.owner.alarm();
		if (order === "alarm first") busy.resume();
		await flush();
		expect(f.row().phase).toBe("QUEUED");
		expect(f.step).not.toHaveBeenCalled();
		queued.resume();
		expect(await pulse).toEqual({ id: m.id, ackAt: probe + 3 });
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
	const start = f.owner.qualify();
	await gate.entered;
	const m = f.message(),
		pulse = f.owner.pulse(m);
	await flush();
	expect(f.row().phase).toBe("WAIT");
	gate.resume();
	expect(await start).toEqual(running);
	expect(await pulse).toEqual({ id: m.id, ackAt: probe });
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
		await f.owner.qualify();
		const gate = f.pause("getAlarm", "QUEUED");
		const m = f.message(),
			pulse = f.owner.pulse(m);
		await gate.entered;
		f.set(ms);
		const alarm = f.owner.alarm();
		gate.resume();
		expect(await pulse).toEqual(
			ms === 1999 ? { id: m.id, ackAt: probe + ms } : failed,
		);
		await alarm;
		if (ms === 2000) await f.veto("PULSE_ACK");
		else expect(f.step).toHaveBeenCalledOnce();
	},
);

it.each(["missing", "replaced", "identity", "phase", "pulse", "stamp"])(
	"V6-R1: no ACK on %s evidence, even with an alarm waiting",
	async (kind) => {
		const f = fixture();
		await f.owner.qualify();
		const gate = f.pause("sync", "QUEUED");
		const pulse = f.owner.pulse(f.message());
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
			["pulse", "stamp"].includes(kind) ? "PULSE_ACK" : "ALARM_COMMIT",
		);
	},
);

it.each(["setAlarm", "sync", "getAlarm"])(
	"V6-R1: %s fails closed without leaking storage errors",
	async (method) => {
		const f = fixture();
		await f.owner.qualify();
		vi.spyOn(f.storage, method).mockRejectedValueOnce(Error("private detail"));
		expect(await f.owner.pulse(f.message())).toEqual(failed);
		await f.veto("ALARM_COMMIT");
	},
);

for (const phase of ["initial", "QUEUED", "BUSY", "WAIT", "STOP_READY"]) {
	it.each(["setAlarm", "sync", "getAlarm"])(
		`V6-R1: STOP preempts ${phase} %s including late writes`,
		async (method) => {
			const f = fixture();
			if (phase === "QUEUED") await f.owner.qualify();
			else if (phase !== "initial") await f.queue(phase === "STOP_READY");
			const gate = f.pause(method, phase === "initial" ? "WAIT" : phase);
			const pending =
				phase === "initial"
					? f.owner.qualify()
					: phase === "QUEUED"
						? f.owner.pulse(f.message())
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
		const work = initial ? f.owner.qualify() : f.owner.alarm();
		await gate.entered;
		const report = vi.fn();
		const observations = Promise.all([
			f.owner.observe().then(report),
			f.owner.qualify().then(report),
		]);
		const m = f.message(),
			ack = vi.fn(),
			pulse = f.owner.pulse(m).then(ack);
		await flush();
		expect(report).not.toHaveBeenCalled();
		expect(ack).not.toHaveBeenCalled();
		expect(f.row().phase).toBe(initial ? "WAIT" : phase);
		gate.resume();
		await Promise.all([observations, work, pulse]);
		const status = last ? { status: "STOP_READY", confirmed: true } : running;
		expect(report.mock.calls).toEqual([[status], [status]]);
		expect(ack).toHaveBeenCalledWith({ id: m.id, ackAt: m.at });
		expect(f.ctx.blockConcurrencyWhile).toHaveBeenCalled();
		expect(f.outside).not.toContain(true);
		if (last) {
			expect(f.row()).toMatchObject({ steps: 288, due: probe + 60000 });
			expect(await f.owner.stop()).toEqual({
				status: "STOPPED",
				confirmed: true,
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
		const m = f.message();
		await f.owner.alarm();
		expect(await f.owner.pulse(m)).toEqual({ id: m.id, ackAt: m.at });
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
	expect(await fresh.pulse(f.message())).toEqual(failed);
	expect(await fresh.observe()).toEqual(failed);
	await f.veto("STOP");
});

it("V6-R1: a stalled commit expires, revokes its queued alarm and cleans the late write", async () => {
	vi.useFakeTimers();
	onTestFinished(() => vi.useRealTimers());
	const f = fixture();
	await f.owner.qualify();
	const gate = f.pause("setAlarm", "QUEUED");
	const pulse = f.owner.pulse(f.message());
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
