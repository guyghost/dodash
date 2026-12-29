import { AsyncLocalStorage } from "node:async_hooks";
import { expect, it, onTestFinished, vi } from "vitest";
import { earlyControl } from "./early-control-worker.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const probe = Date.UTC(2026, 11, 29, 1, 2);
const failed = { status: "FAILED", alive: false, stop: true };
const confirmed = (status) => ({ status, confirmed: true });
class Base {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
function fixture() {
	let at = probe,
		locked = false;
	// An unrelated duplicate may run a short SQLite read while the first
	// invocation awaits its RPC. Only the RPC's own context must be unlocked.
	const gate = new AsyncLocalStorage();
	const storage = createJournalStorage();
	onTestFinished(() => storage.close());
	const errors = [],
		effects = [];
	const ctx = {
		id: "P2.1z10-v1-control",
		storage,
		async blockConcurrencyWhile(fn) {
			if (locked) throw Error("REENTRANT");
			locked = true;
			try {
				return await gate.run(true, fn);
			} finally {
				locked = false;
			}
		},
	};
	const owner = {
		qualify: vi.fn(() => {
			effects.push(["qualify", gate.getStore() === true]);
			return confirmed("RUNNING");
		}),
		observe: vi.fn(() => {
			effects.push(["observe", gate.getStore() === true]);
			return confirmed("RUNNING");
		}),
		pulse: vi.fn(({ id }) => {
			effects.push(["pulse", gate.getStore() === true]);
			return { id, ackAt: at };
		}),
		stop: vi.fn(() => confirmed("STOPPED")),
	};
	const env = {
		CONTROL: { idFromName: (name) => name },
		VERSION: { id: crypto.randomUUID() },
		PROBE_AT: probe,
		OWNER: owner,
	};
	const { EarlyControl } = earlyControl(
		Base,
		Base,
		() => at,
		undefined,
		() => (code) => errors.push(code),
	);
	const control = new EarlyControl(ctx, env);
	function suspend(name, nth = 1) {
		const entered = Promise.withResolvers(),
			resume = Promise.withResolvers(),
			done = Promise.withResolvers();
		const original = storage[name];
		storage[name] = async (...args) => {
			if (--nth !== 0) return original(...args);
			entered.resolve();
			await resume.promise;
			try {
				return await original(...args);
			} finally {
				done.resolve();
			}
		};
		return {
			entered: entered.promise,
			resume: resume.resolve,
			done: done.promise,
		};
	}
	return {
		control,
		owner,
		errors,
		effects,
		ctx,
		storage,
		suspend,
		at: (offset) => {
			at = probe + offset;
		},
		row: () => storage.sql.exec("SELECT * FROM early_control").toArray()[0],
	};
}

it("V6-R1: queued wake and duplicate wait for the WAIT reread; no RPC inside the SQLite fence", async () => {
	const f = fixture(),
		pause = f.suspend("sync", 2);
	const start = f.control.start();
	await pause.entered;
	f.at(1000);
	const a = f.control.alarm(),
		b = f.control.alarm();
	await Promise.resolve();
	expect(f.row().phase).toBe("WAIT");
	expect(await f.control.inspect()).toEqual(failed);
	expect(f.owner.observe).not.toHaveBeenCalled();
	pause.resume();
	await Promise.all([start, a, b]);
	expect(f.effects).toEqual([
		["qualify", false],
		["pulse", false],
		["observe", false],
		["pulse", false],
	]);
	expect(await f.storage.getAlarm()).toBe(probe + 2000);
	expect(f.errors).toEqual([]);
});
it("V6-R1: early delivery with a consumed timestamp restores only the same watchdog", async () => {
	const f = fixture(),
		pause = f.suspend("getAlarm");
	const start = f.control.start();
	await pause.entered;
	const wake = f.control.alarm();
	expect(await f.control.inspect()).toEqual(failed);
	expect(f.owner.qualify).not.toHaveBeenCalled();
	pause.resume();
	await Promise.all([start, wake]);
	f.at(999);
	await f.storage.deleteAlarm();
	await f.control.alarm();
	expect(await f.storage.getAlarm()).toBe(probe + 1000);
	expect(f.owner.pulse).toHaveBeenCalledTimes(1);
	expect(f.errors).toEqual([]);
});
it.each(["setAlarm", "sync", "getAlarm"])(
	"V6-R1: STOP during %s revokes the wait and any queued delivery before resumption",
	async (name) => {
		const f = fixture(),
			pause = f.suspend(name, 2);
		const start = f.control.start();
		await pause.entered;
		f.at(1000);
		const wake = f.control.alarm();
		expect(await f.control.stop()).toEqual(failed);
		expect(f.owner.stop).toHaveBeenCalledTimes(1);
		pause.resume();
		await pause.done;
		await Promise.all([start, wake]);
		await new Promise((r) => setImmediate(r));
		expect(f.owner.observe).not.toHaveBeenCalled();
		expect(await f.storage.getAlarm()).toBeNull();
		expect(f.row().phase).toBe("FAILED");
		expect(f.errors).toEqual(["STOP"]);
	},
);
it.each([1, 2, 3])(
	"V6-R1: a substituted deadline in commit %i prevents all subsequent owner effects",
	async (n) => {
		const f = fixture(),
			pause = f.suspend("sync", n);
		const start = f.control.start();
		if (n === 3) {
			await start;
			f.at(1000);
		}
		const turn = n === 3 ? f.control.alarm() : start;
		await pause.entered;
		await f.storage.setAlarm(probe + 99);
		const duplicate = f.control.alarm();
		pause.resume();
		await Promise.all([turn, duplicate]);
		expect(f.errors).toEqual(["ALARM_COMMIT"]);
		expect(f.owner.qualify).toHaveBeenCalledTimes(n === 1 ? 0 : 1);
		expect(f.owner.observe).not.toHaveBeenCalled();
		expect(f.owner.stop).toHaveBeenCalledTimes(1);
		expect(await f.storage.getAlarm()).toBeNull();
	},
);
it("V6-R1: lost lock entry is ALARM_COMMIT without leaking the thrown message", async () => {
	const f = fixture();
	f.ctx.blockConcurrencyWhile = () => {
		throw Error("private data");
	};
	expect(await f.control.start()).toEqual(failed);
	expect(f.owner.qualify).not.toHaveBeenCalled();
	expect(f.errors).toEqual(["ALARM_COMMIT"]);
	expect(f.owner.stop).toHaveBeenCalledTimes(1);
});
it("V6-R1: a pulse received at exactly two seconds cannot move the durable watchdog to WAIT", async () => {
	const f = fixture();
	f.owner.pulse.mockImplementation(({ id, at }) => {
		f.at(2000);
		return { id, ackAt: at + 2000 };
	});
	expect(await f.control.start()).toEqual(failed);
	expect(f.errors).toEqual(["PULSE_ACK"]);
	expect(await f.storage.getAlarm()).toBeNull();
});
it("V6-R1: expiry at the watchdog deadline fails closed and never observes again", async () => {
	const f = fixture();
	await f.control.start();
	f.at(60000);
	await f.control.alarm();
	expect(f.errors).toEqual(["WATCH_LOST"]);
	expect(f.owner.observe).not.toHaveBeenCalled();
	expect(await f.storage.getAlarm()).toBeNull();
});
it("V6-R1: lost terminal sync cannot leave a successful closure", async () => {
	const f = fixture();
	await f.control.start();
	f.owner.observe
		.mockReturnValueOnce(confirmed("STOP_READY"))
		.mockReturnValueOnce(confirmed("STOPPED"));
	let lost = false;
	f.storage.sync = async () => {
		if (!lost && f.row().phase === "STOPPED") {
			lost = true;
			throw Error("private");
		}
	};
	f.at(1000);
	await f.control.alarm();
	expect(await f.control.inspect()).toEqual(failed);
	expect(f.row().phase).toBe("FAILED");
	expect(f.errors).toEqual(["UNCERTAIN"]);
});

it("V6-R1: a failed owner RPC refuses STEP and never reaches the pulse", async () => {
	const f = fixture();
	f.owner.qualify.mockRejectedValueOnce(Error("private"));
	expect(await f.control.start()).toEqual(failed);
	expect(f.errors).toEqual(["STEP"]);
	expect(f.owner.pulse).not.toHaveBeenCalled();
	expect(await f.storage.getAlarm()).toBeNull();
});
it("V6-R1: successful cleanup is not exposed until the STOPPED row is synchronized", async () => {
	const f = fixture();
	await f.control.start();
	f.owner.observe
		.mockReturnValueOnce(confirmed("STOP_READY"))
		.mockReturnValueOnce(confirmed("STOPPED"));
	const pause = f.suspend("sync", 3);
	f.at(1000);
	const wake = f.control.alarm();
	await pause.entered;
	expect(f.row().phase).toBe("STOPPED");
	expect(await f.control.inspect()).toEqual(failed);
	pause.resume();
	await wake;
	expect((await f.control.inspect()).status).toBe("STOPPED");
	expect(f.errors).toEqual([]);
});
