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
const reply = ({ type, id, nonce }) =>
	type === "PREPARE"
		? { type: "CHALLENGE", id, nonce: crypto.randomUUID() }
		: { type: "ACK", id, nonce };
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
		pulse: vi.fn((message) => {
			effects.push([message.type, gate.getStore() === true]);
			return reply(message);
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
		["PREPARE", false],
		["CONFIRM", false],
		["observe", false],
		["PREPARE", false],
		["CONFIRM", false],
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
	expect(f.owner.pulse).toHaveBeenCalledTimes(2);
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
	f.owner.pulse.mockImplementation((message) => {
		f.at(message.type === "PREPARE" ? 1200 : 2000);
		return reply(message);
	});
	expect(await f.control.start()).toEqual(failed);
	expect(f.owner.pulse).toHaveBeenCalledTimes(2);
	expect(f.errors).toEqual(["PULSE_EXPIRED"]);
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

// The fixture only owns the controller clock. No remote timestamp is ever
// emitted, not even by the owner stub, except in explicit rejection cases.
const uuid4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function veto(f, code, count) {
	expect(await f.control.inspect()).toEqual(failed);
	expect(f.row().phase).toBe("FAILED");
	expect(await f.storage.getAlarm()).toBeNull();
	await f.control.alarm();
	expect(await f.control.start()).toEqual(failed);
	expect(f.owner.pulse).toHaveBeenCalledTimes(count);
	expect(f.owner.stop).toHaveBeenCalledTimes(1);
	expect(f.errors).toEqual([code]);
}
it("V6-E1: a fresh UUIDv4 pair and no clock fields on each turn; 1999 ms across both RPCs is timely", async () => {
	const f = fixture(),
		ids = new Set();
	for (let turn = 0; turn < 5; turn++) {
		const begin = turn * 2999,
			nonce = crypto.randomUUID();
		f.at(begin);
		f.owner.pulse.mockImplementation((message) => {
			f.at(begin + (message.type === "PREPARE" ? 1100 : 1999));
			return { ...reply(message), nonce };
		});
		if (turn) await f.control.alarm();
		else await f.control.start();
		const [[prepare], [confirm]] = f.owner.pulse.mock.calls.slice(-2);
		expect(prepare).toStrictEqual({
			type: "PREPARE",
			id: expect.stringMatching(uuid4),
		});
		expect(confirm).toStrictEqual({ type: "CONFIRM", id: prepare.id, nonce });
		ids.add(prepare.id);
		expect(f.row()).toMatchObject({
			phase: "WAIT",
			stamp: probe + begin + 1999,
			due: probe + begin + 2999,
		});
	}
	expect(ids.size).toBe(5);
	expect(f.owner.pulse).toHaveBeenCalledTimes(10);
	expect(f.errors).toEqual([]);
});
it.each([
	[2000, 2000, "PULSE_EXPIRED", 1],
	[1, 2001, "PULSE_EXPIRED", 2],
	[-1, 0, "PULSE_CLOCK", 1],
	[1000, 999, "PULSE_CLOCK", 2],
])(
	"V6-E1: local challenge at %i ms, ACK at %i ms: %s",
	async (first, last, code, count) => {
		const f = fixture();
		f.owner.pulse.mockImplementation((message) => {
			f.at(message.type === "PREPARE" ? first : last);
			return reply(message);
		});
		await f.control.start();
		await veto(f, code, count);
	},
);
for (const stage of ["PREPARE", "CONFIRM"]) {
	const count = stage === "PREPARE" ? 1 : 2;
	it.each([
		["legacy", (r) => ({ id: r.id, ackAt: probe }), "PULSE_FORMAT"],
		["extra", (r) => ({ ...r, at: 0 }), "PULSE_FORMAT"],
		["missing", (r) => ({ type: r.type, id: r.id }), "PULSE_FORMAT"],
		[
			"wrong type",
			(r) => ({ ...r, type: stage === "PREPARE" ? "ACK" : "CHALLENGE" }),
			"PULSE_FORMAT",
		],
		["null", () => null, "PULSE_FORMAT"],
		["id", (r) => ({ ...r, id: crypto.randomUUID() }), "PULSE_IDENTITY"],
		[
			"nonce v1",
			(r) => ({ ...r, nonce: "11111111-1111-1111-8111-111111111111" }),
			"PULSE_FORMAT",
		],
		[
			"id v1",
			(r) => ({ ...r, id: "11111111-1111-1111-8111-111111111111" }),
			"PULSE_FORMAT",
		],
		[
			"lost reply",
			() => {
				throw Error("sensitive");
			},
			"PULSE_CONFIRM",
		],
	])(`V6-E1: ${stage} refuses %s without retries`, async (_, mutate, code) => {
		const f = fixture();
		f.owner.pulse.mockImplementation((message) =>
			message.type === stage ? mutate(reply(message)) : reply(message),
		);
		await f.control.start();
		await veto(f, code, count);
	});
	it(`V6-E1: STOP during ${stage} revokes an outstanding reply and prevents late scheduling`, async () => {
		const f = fixture(),
			entered = Promise.withResolvers(),
			pending = Promise.withResolvers();
		f.owner.pulse.mockImplementation((message) => {
			if (message.type !== stage) return reply(message);
			entered.resolve(message);
			return pending.promise;
		});
		const start = f.control.start(),
			message = await entered.promise;
		await f.control.alarm();
		expect(f.owner.observe).not.toHaveBeenCalled();
		expect(f.row().phase).toBe("ACTIVE");
		expect(await f.control.stop()).toEqual(failed);
		expect(f.owner.stop).toHaveBeenCalledTimes(1);
		pending.resolve(reply(message));
		expect(await start).toEqual(failed);
		await veto(f, "STOP", count);
	});
	it(`V6-E1: ${stage} never receives a fresh two-second timer; a lost reply cannot be replayed`, async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		onTestFinished(() => vi.useRealTimers());
		const f = fixture(),
			pending = Promise.withResolvers();
		let held;
		f.owner.pulse.mockImplementation(async (message) => {
			if (message.type === stage) {
				held = message;
				return pending.promise;
			}
			await new Promise((resolve) => setTimeout(resolve, 1300));
			f.at(1300);
			return reply(message);
		});
		const start = f.control.start();
		await vi.advanceTimersByTimeAsync(1999);
		expect(held.type).toBe(stage);
		expect(f.owner.stop).not.toHaveBeenCalled();
		f.at(2000);
		await vi.advanceTimersByTimeAsync(1);
		expect(f.owner.stop).toHaveBeenCalledTimes(1);
		pending.resolve(reply(held));
		await start;
		await veto(f, "PULSE_EXPIRED", count);
	});
}
it("V6-E1: a previously confirmed nonce cannot replace the fifth ACK even under its fresh id", async () => {
	const f = fixture();
	await f.control.start();
	const first = f.owner.pulse.mock.calls[1][0].nonce;
	for (let i = 1; i < 4; i++) {
		f.at(i * 1000);
		await f.control.alarm();
	}
	f.owner.pulse.mockImplementation((message) =>
		message.type === "PREPARE"
			? reply(message)
			: { type: "ACK", id: message.id, nonce: first },
	);
	f.at(4000);
	await f.control.alarm();
	await veto(f, "PULSE_CHALLENGE", 10);
});

for (const name of ["setAlarm", "sync", "getAlarm"]) {
	it.each([
		[2000, "PULSE_EXPIRED"],
		[1799, "PULSE_CLOCK"],
	])(
		`V6-E1: WAIT ${name} at %i ms fails the same window after ACK at 1800 ms (%s)`,
		async (offset, code) => {
			const f = fixture(),
				pause = f.suspend(name, 2);
			f.owner.pulse.mockImplementation((message) => {
				f.at(message.type === "PREPARE" ? 1200 : 1800);
				return reply(message);
			});
			const start = f.control.start();
			await pause.entered;
			expect(await f.control.inspect()).toEqual(failed);
			f.at(offset);
			pause.resume();
			await start;
			await veto(f, code, 2);
		},
	);
}
