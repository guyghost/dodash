import { expect, it, onTestFinished, vi } from "vitest";
import { earlyAuthorityFixture } from "./early-authority-fixture.mjs";
import { createEarlyEngines } from "./early-engine.mjs";
import { earlyPilotOwner } from "./early-pilot.mjs";
import { createJournalStorage } from "./journal-node.mjs";

const confirmed = (status) => ({ status, confirmed: true });
const blocked = { status: "BLOCKED", confirmed: false };
class DO {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}
}
async function setup(read = async () => ({ status: 429 })) {
	const fixture = await earlyAuthorityFixture();
	const storage = createJournalStorage();
	storage.sql.databaseSize = 1000;
	let at = fixture.at,
		active = false,
		object;
	const now = () => at;
	const observe = vi.fn(async () => confirmed("STOPPED"));
	const ctx = { id: "P2.1z10-v1-pilot", storage };
	const env = {
		VERSION: { id: fixture.workerVersion },
		IMAGE: fixture.image,
		OWNER: {
			idFromName: (v) => v,
			get: (id) => {
				expect(id).toBe("P2.1z10-v1-qualification");
				return { observe };
			},
		},
	};
	const starts = [],
		calls = [];
	const alert = vi.fn(async ({ id }) => ({ id, ackAt: at }));
	const destroy = async () => {
		active = false;
	};
	const Pilot = earlyPilotOwner(DO, {
		pins: fixture.pins,
		now,
		ports: (_ctx, _env, guard) => ({
			storage,
			box: {
				stopped: () => !active,
				destroy,
				openEngines(identity) {
					guard();
					expect(active).toBe(false);
					active = true;
					starts.push(identity);
					return createEarlyEngines({
						...identity,
						request: () => {
							throw Error("UNEXPECTED");
						},
						destroy,
					});
				},
			},
			market:
				({ binding, guard, projection }) =>
				async (_url, init) => {
					guard();
					expect(projection().confirmed).toBe(true);
					expect(binding.event.type).toBe("ARM");
					calls.push(at);
					return read(init.signal);
				},
			alert,
			waitUntil: async (t, signal) => {
				signal.throwIfAborted();
				at = t;
			},
		}),
	});
	const restart = () => {
		object = new Pilot(ctx, env);
	};
	restart();
	onTestFinished(async () => {
		try {
			if (active) await object.stop();
		} finally {
			storage.close();
		}
	});
	const control = fixture.controlVersion;
	const challenge = () => object.challenge(fixture.qualification, control);
	async function issue() {
		const out = await challenge();
		expect(out).toEqual({
			...confirmed("CHALLENGED"),
			challenge: expect.stringMatching(/^[0-9a-f]{64}$/),
			startAt: fixture.plan.startAt,
		});
		return fixture.response(out.challenge);
	}
	async function arm() {
		const packet = await issue();
		expect(await object.arm(packet, control)).toEqual(confirmed("RUNNING"));
		return packet;
	}
	async function pulse() {
		const id = crypto.randomUUID();
		expect(await object.pulse({ id, at }, control)).toEqual({ id, ackAt: at });
	}
	async function wake() {
		const next = await storage.getAlarm();
		expect(next).toBeGreaterThan(at);
		while (at + 20000 < next) {
			at += 20000;
			await pulse();
		}
		at = next;
		await object.alarm();
	}
	async function drive() {
		for (let i = 0; i < 10 && (await storage.getAlarm()); i++) await wake();
	}
	return {
		fixture,
		ctx,
		env,
		storage,
		starts,
		alert,
		calls,
		observe,
		restart,
		challenge,
		issue,
		arm,
		pulse,
		control,
		now,
		wake,
		drive,
		set: (t) => {
			at = t;
		},
		get object() {
			return object;
		},
	};
}
it("V5: only the private singleton can consume one verified qualification and one operational challenge", async () => {
	const f = await setup();
	expect(f.object.fetch().status).toBe(403);
	expect(await f.object.observe(f.control)).toEqual(blocked);
	await f.object.alarm();
	expect(f.calls).toEqual([]);
	expect(f.starts).toEqual([]);
	const packet = await f.issue();
	f.restart();
	expect(await f.challenge()).toEqual(blocked);
	expect(await f.object.arm(packet, f.control)).toEqual(confirmed("RUNNING"));
	expect(await f.object.arm(packet, f.control)).toEqual(blocked);
	expect(f.observe).toHaveBeenCalledTimes(2);
	expect(f.starts).toHaveLength(1);
	expect(f.calls).toEqual([]);
	await f.pulse();
	expect(Object.keys(f.alert.mock.calls[0][0]).sort()).toEqual([
		"at",
		"id",
		"status",
	]);
	expect(await f.object.stop()).toEqual(confirmed("STOPPED"));
	expect(await f.storage.getAlarm()).toBeNull();
	f.restart();
	expect(await f.challenge()).toEqual(blocked);
	expect(await f.object.observe(f.control)).toEqual(confirmed("STOPPED"));
});
it.each(["id", "worker", "image", "qualification", "busy"])(
	"V5: refuses %s substitution or exclusion failure before issuing any challenge",
	async (key) => {
		const f = await setup();
		if (key === "id") f.ctx.id = "wrong";
		if (key === "worker") f.env.VERSION.id = crypto.randomUUID();
		if (key === "image") f.env.IMAGE = `sha256:${"1".repeat(64)}`;
		if (key === "qualification") f.fixture.qualification[25] ^= 1;
		if (key === "busy") f.observe.mockResolvedValue(confirmed("RUNNING"));
		expect(await f.challenge()).toEqual(blocked);
		expect(f.calls).toEqual([]);
		expect(f.starts).toEqual([]);
		expect(await f.storage.getAlarm()).toBeNull();
	},
);
it.each(["audit", "command", "control", "exclusion"])(
	"V5: %s is independently rechecked at consumption; no engine on refusal",
	async (key) => {
		const f = await setup();
		const packet = await f.issue();
		if (key === "audit")
			f.storage.sql.exec("UPDATE early_pilot SET audit=X'AB'");
		if (key === "command") packet[50] ^= 1;
		if (key === "exclusion") f.observe.mockResolvedValue(confirmed("RUNNING"));
		expect(
			await f.object.arm(
				packet,
				key === "control" ? crypto.randomUUID() : f.control,
			),
		).toEqual(blocked);
		expect(f.starts).toEqual([]);
		expect(await f.storage.getAlarm()).toBeNull();
		expect(await f.challenge()).toEqual(blocked);
	},
);
it("V6: cold owner reauthenticates after S, transfers a confirmed WAITING prefix and respects 429 without retry", async () => {
	const f = await setup();
	await f.arm();
	await f.wake();
	expect(f.now()).toBe(f.fixture.plan.startAt);
	f.restart();
	expect(await f.object.observe(f.control)).toEqual(confirmed("RUNNING"));
	expect(f.starts.map((e) => e.generation)).toEqual([1, 2]);
	expect(f.starts[0].owner).not.toBe(f.starts[1].owner);
	f.restart();
	await f.wake();
	expect(f.starts.map((e) => e.generation)).toEqual([1, 2, 3]);
	await f.drive();
	expect(f.calls).toEqual(Array(4).fill(f.fixture.plan.firstDueAt));
	expect(f.storage.sql.exec("SELECT code FROM release_veto").toArray()).toEqual(
		[{ code: "RATE_LIMIT" }],
	);
	expect(await f.storage.getAlarm()).toBeNull();
});
it.each(["missing", "watch", "lost", "version", "running", "receipt"])(
	"V6: veto on %s at wake, never reacquire or issue a market call",
	async (key) => {
		const f = await setup();
		await f.arm();
		f.restart();
		if (key === "missing") await f.storage.deleteAlarm();
		if (key === "watch") f.set(f.now() + 60000);
		if (key === "lost")
			f.storage.sql.exec("UPDATE early_admission SET spent='wrong'");
		if (key === "version") f.env.VERSION.id = crypto.randomUUID();
		if (key === "running")
			f.storage.sql.exec("UPDATE release_slice SET phase='RUNNING'");
		if (key === "receipt") f.storage.sql.exec("DELETE FROM aj_ack");
		expect(await f.object.observe(f.control)).toEqual({
			status: "FAILED",
			confirmed: false,
		});
		expect(f.calls).toEqual([]);
		expect(await f.storage.getAlarm()).toBeNull();
		expect(f.starts).toHaveLength(1);
	},
);
it("V5: independent STOP interrupts four outstanding reads, survives late replies and duplicate alarm", async () => {
	const gate = Promise.withResolvers(),
		pending = Promise.withResolvers();
	const f = await setup((signal) => {
		gate.resolve(signal);
		return pending.promise;
	});
	await f.arm();
	const done = f.drive();
	try {
		const signal = await Promise.race([
			gate.promise,
			done.then(() => {
				throw Error("NO_READ");
			}),
		]);
		expect(await f.object.stop()).toEqual(confirmed("STOPPED"));
		expect(signal.aborted).toBe(true);
	} finally {
		pending.resolve({ status: 429 });
	}
	await done;
	await f.object.alarm();
	expect(await f.storage.getAlarm()).toBeNull();
	expect(f.storage.sql.exec("SELECT code FROM release_veto").toArray()).toEqual(
		[{ code: "STOP" }],
	);
});

it("V5: STOP on an evicted pilot retires the durable economic owner without starting a replacement", async () => {
	const f = await setup();
	await f.arm();
	f.restart();
	expect(await f.object.stop()).toEqual(confirmed("STOPPED"));
	expect(f.starts).toHaveLength(1);
	expect(await f.storage.getAlarm()).toBeNull();
	const [{ body }] = f.storage.sql.exec("SELECT body FROM aj_head").toArray();
	expect(JSON.parse(body).head.state).toMatchObject({
		code: "STOP",
		owner: null,
	});
});
it("V5: a re-used independent pulse cannot refresh the control deadline", async () => {
	const f = await setup();
	await f.arm();
	const id = crypto.randomUUID(),
		at = f.now();
	expect(await f.object.pulse({ id, at }, f.control)).toEqual({
		id,
		ackAt: at,
	});
	expect(await f.object.pulse({ id, at }, f.control)).toEqual(
		confirmed("STOPPED"),
	);
	expect(f.alert).toHaveBeenCalledTimes(1);
	expect(await f.storage.getAlarm()).toBeNull();
});

it("V5: STOP before signed admission survives the first cold start and denies all new effects", async () => {
	const f = await setup();
	expect(await f.object.stop()).toEqual(confirmed("STOPPED"));
	f.restart();
	expect(await f.challenge()).toEqual(blocked);
	expect(f.starts).toHaveLength(0);
	expect(await f.storage.getAlarm()).toBeNull();
});
it("V6: independent control version substitution after ARM vetoes the pilot before any reads", async () => {
	const f = await setup();
	await f.arm();
	expect(await f.object.observe(crypto.randomUUID())).toEqual({
		status: "FAILED",
		confirmed: false,
	});
	expect(await f.storage.getAlarm()).toBeNull();
	expect(f.calls).toEqual([]);
});
