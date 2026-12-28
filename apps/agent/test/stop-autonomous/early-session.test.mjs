import { expect, it, onTestFinished, vi } from "vitest";
import { createEarlyAdmission } from "./early-admission.mjs";
import { earlyDossier } from "./early-admission-fixture.mjs";
import { createEarlyEngines, isEarlyReaders } from "./early-engine.mjs";
import { createEarlySession } from "./early-session.mjs";
import { createJournalStorage } from "./journal-node.mjs";

function stages({
	qualifiedAt: t,
	codeHash,
	configHash,
	image,
	workerVersion,
	qualificationHash,
	reservations,
}) {
	const artifact = { generation: 1, codeHash, configHash, image };
	return [
		{
			...artifact,
			type: "STAGED",
			now: t - 3000,
			testsHash: "1".repeat(64),
			rollbackHash: "2".repeat(64),
			isolated: true,
		},
		{
			...artifact,
			type: "DEPLOYED",
			now: t - 2000,
			workerVersion,
			exclusive: true,
			independent: true,
		},
		{
			generation: 1,
			type: "QUALIFIED",
			now: t,
			startedAt: t - 1000,
			workerVersion,
			image,
			qualificationHash,
			closed: true,
			verified: true,
			reservations,
		},
	];
}
async function prepare({
	lose = false,
	read = async () => ({ status: 429 }),
} = {}) {
	const { owner, pins, at, packet, plan } = await earlyDossier();
	const storage = createJournalStorage();
	let clock = at,
		session;
	const now = () => clock;
	const admission = createEarlyAdmission({ storage, owner, pins, now });
	const binding = await admission.admit(
		await packet(await admission.challenge()),
	);
	expect(binding?.event.type).toBe("ARM");
	const engine = vi.fn(() => {
		throw Error("UNEXPECTED_CALCULATION");
	});
	const destroy = vi.fn(async () => {});
	const calls = [],
		alerts = [];
	const openEngines = vi.fn((options) => {
		const group = createEarlyEngines({ ...options, request: engine, destroy });
		expect(isEarlyReaders(group.first, group.second)).toBe(true);
		return group;
	});
	function create(records = stages(pins)) {
		session = createEarlySession({
			storage,
			binding,
			records,
			now,
			openEngines,
			stopped: () => destroy.mock.calls.length === 1,
			async waitUntil(target, signal) {
				signal.throwIfAborted();
				clock = target;
			},
			async alert(message) {
				alerts.push(message);
				return { id: lose ? "wrong" : message.id, ackAt: now() };
			},
			request(_, init) {
				calls.push({ at: now(), type: JSON.parse(init.body).type });
				return read(init.signal);
			},
		});
		return session;
	}
	onTestFinished(async () => {
		try {
			if (
				session &&
				openEngines.mock.calls.length &&
				!destroy.mock.calls.length
			)
				await session.stop();
		} finally {
			storage.close();
		}
	});
	const state = () => session.projection().head.state;
	async function start() {
		expect(await session.start()).toBe("SCHEDULED");
		expect(session.projection().confirmed).toBe(true);
		expect(state()).toMatchObject({
			run: plan.run,
			owner,
			simulated: false,
			revision: 0,
		});
		expect(await storage.getAlarm()).toBeGreaterThan(clock);
	}
	async function first() {
		await start();
		for (let i = 0; i < 12; i++) {
			const target = await storage.getAlarm();
			expect(target).toBeGreaterThan(clock);
			if (state().watchUntil - target <= 120000) {
				clock = Math.max(clock, target - 3000);
				const previous = state().watchUntil;
				expect(["WAITING", "HEALTHY"]).toContain(await session.pulse());
				expect(state().watchUntil).toBeGreaterThan(previous);
				expect(state().watchUntil).toBe(clock + 300000);
			}
			clock = target;
			const result = await session.alarm();
			if (result !== "SCHEDULED") return result;
			await session.flush();
		}
		throw Error("MISSING_FIRST_CANDLE");
	}
	async function terminal(code) {
		expect(storage.sql.exec("SELECT code FROM release_veto").toArray()).toEqual(
			[{ code }],
		);
		expect(state()).toMatchObject({ owner: null, revision: 0, code });
		expect(await storage.getAlarm()).toBeNull();
		expect(await session.alarm()).toBe("DUPLICATE");
		expect(await session.pulse()).toBe("UNAVAILABLE");
		expect(await session.recover()).toBe("REFUSED");
		expect(await session.stop()).toBe("STOPPED");
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(engine).not.toHaveBeenCalled();
	}
	return {
		create,
		start,
		first,
		terminal,
		storage,
		calls,
		alerts,
		pins,
		openEngines,
		state,
		plan,
	};
}

it("signed EARLY renews the watch before C1 and stops on 429 without retry", async () => {
	const f = await prepare();
	f.create();
	expect(await f.first()).toBe("STOPPED");
	expect(f.alerts.length).toBeGreaterThan(0);
	for (const a of f.alerts)
		expect(Object.keys(a).sort()).toEqual(["at", "id", "status"]);
	await f.terminal("RATE_LIMIT");
	expect(f.state().summary.candles).toBe(4);
	expect(f.calls).toEqual(
		Array(4).fill({ type: "candleSnapshot", at: f.plan.firstDueAt }),
	);
});

it("signed EARLY rejects a mismatched watch acknowledgement and removes the pending alarm", async () => {
	const f = await prepare({ lose: true });
	const session = f.create();
	await f.start();
	expect(await session.pulse()).toBe("UNAVAILABLE");
	await f.terminal("WATCH_LOST");
	expect(f.calls).toHaveLength(0);
});

it("signed EARLY STOP aborts C1 and cannot be overwritten by late 429 responses", async () => {
	const gate = Promise.withResolvers(),
		pending = Promise.withResolvers();
	const f = await prepare({
		read(signal) {
			gate.resolve(signal);
			return pending.promise;
		},
	});
	const session = f.create();
	const done = f.first();
	const signal = await Promise.race([
		gate.promise,
		done.then(() => {
			throw Error("NO_READ");
		}),
	]);
	try {
		expect(await session.stop()).toBe("STOPPED");
		expect(signal.aborted).toBe(true);
	} finally {
		pending.resolve({ status: 429 });
	}
	expect(await done).toBe("STOPPED");
	await f.terminal("STOP");
});

it("signed EARLY refuses incomplete or substituted independent records before engines or alarms", async () => {
	const f = await prepare();
	const records = stages(f.pins);
	expect(() => f.create(records.slice(1))).toThrow();
	records[2].qualificationHash = "3".repeat(64);
	expect(() => f.create(records)).toThrow();
	expect(f.openEngines).not.toHaveBeenCalled();
	expect(await f.storage.getAlarm()).toBeNull();
});
