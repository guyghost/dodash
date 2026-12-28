import { describe, expect, it } from "vitest";
import {
	type AutonomousEarlyEvent as Event,
	initialAutonomousEarly as initial,
	planAutonomousEarly,
	resolveAutonomousEarly as step,
} from "./paper-stop-autonomous-early.js";
import { createAutonomousEarlyActor } from "./paper-stop-autonomous-early.machine.js";

const generation = 1,
	now = Date.UTC(2026, 11, 30, 22);
const plan = planAutonomousEarly(now, []);
if (plan === "BLOCKED") throw Error("BLOCKED");
const { run, startAt, lastDueAt, leaseUntil } = plan;
const h = (v: string) => v.repeat(64);
const artifact = {
	generation,
	image: `sha256:${h("a")}`,
	codeHash: h("b"),
	configHash: h("c"),
};
const workerVersion = "75d62468-5485-4db8-8ed6-7f57d854c120";
const target = {
	generation,
	workerVersion,
	image: artifact.image,
	qualificationHash: h("d"),
	verified: true,
	reservations: [],
} as const;
const hash = h("e"),
	owner = "early-test-owner";
const head = { generation, run, hash, confirmed: true } as const;
const events = [
	{
		type: "STAGED",
		...artifact,
		now: now - 1800000,
		testsHash: h("1"),
		rollbackHash: h("2"),
		isolated: true,
	},
	{
		type: "DEPLOYED",
		...artifact,
		now: now - 1800000,
		workerVersion,
		exclusive: true,
		independent: true,
	},
	{ type: "QUALIFIED", ...target, now, startedAt: now - 1800000, closed: true },
	{
		type: "INSPECTED",
		...target,
		now: startAt - 60000,
		plan,
		hash,
		owner,
		watchUntil: startAt + 240000,
		challenge: h("3"),
		protocol: "P2.1z10-v1",
		profile: "CLOUDFLARE_SHARED_V1",
		exclusive: true,
		embargo: true,
		approved: true,
	},
	{
		type: "CONFIRMED",
		...head,
		now: startAt - 1,
		seq: 1,
		armed: true,
		simulated: false,
		owner,
		root: h("4"),
	},
	{
		type: "RECOVERED",
		...head,
		now: startAt + 1,
		previousOwner: owner,
		owner: "owner2",
		root: h("5"),
	},
	{
		type: "FINISHED",
		...head,
		now: lastDueAt,
		owner: "owner2",
		root: h("6"),
		publications: 288,
		decisions: 1152,
	},
	{
		type: "CLOSED",
		generation,
		run,
		hash,
		now: leaseUntil - 1,
		finishRoot: h("6"),
		matched: true,
		closed: true,
		owner: null,
		alarm: null,
		inFlight: 0,
		instances: 0,
	},
] as const satisfies readonly Event[];
const stateAt = (i: number) => events.slice(0, i).reduce(step, initial());
const altered = (i: number, patch: object) =>
	step(stateAt(i), { ...events[i], ...patch } as Event);
describe("P2.1z10 — private EARLY coordinator", () => {
	it("agrees with XState through owner transfer, confirmation and sealed cleanup", () => {
		const actor = createAutonomousEarlyActor().start();
		let s = initial();
		for (const event of events) {
			actor.send(structuredClone(event));
			s = step(s, event);
			expect(actor.getSnapshot().context.control).toEqual(s);
			expect(actor.getSnapshot().value).toBe(s.phase);
			expect(Object.isFrozen(s)).toBe(true);
		}
		expect(s).toMatchObject({ phase: "sealed", owner: null });
		expect(step(s, events[0])).toBe(s);
		actor.stop();
	});
	it("binds qualification to a locked artifact and at most thirty minutes", () => {
		for (const [i, patch] of [
			[0, { isolated: false }],
			[1, { codeHash: h("5") }],
			[1, { exclusive: false }],
			[2, { workerVersion: "x" }],
			[2, { now: now + 1 }],
			[2, { closed: false }],
			[2, { image: `sha256:${h("6")}` }],
			[2, { generation: 2 }],
		] as const)
			expect(altered(i, patch).phase).toBe("failed");
		const conflict = altered(2, {
			reservations: [{ archiveStart: startAt, lastDueAt: startAt }],
		});
		expect(conflict.code).toBe("CONFLICT");
		expect(step(conflict, events[2])).toBe(conflict);
	});
	it("blocks missing or substituted proof, a fresh collision and challenge replay", () => {
		for (const patch of [
			{ plan: { ...events[3].plan, startAt: startAt + 1 } },
			{ approved: false },
			{ embargo: false },
			{ watchUntil: startAt + 240001 },
			{ profile: "DAY" },
			{ protocol: "P2.1z-v1" },
			{ qualificationHash: h("b") },
			{ verified: false },
			{ reservations: [{ archiveStart: leaseUntil, lastDueAt: leaseUntil }] },
		]) {
			const s = altered(3, patch);
			expect(s).toMatchObject({ phase: "planned", code: "BLOCKED" });
			expect(step(s, events[3]).code).toBe("BLOCKED");
			expect(step(s, { ...events[3], challenge: h("a") }).phase).toBe(
				"pending",
			);
		}
		const leaked = altered(3, { price: 123 });
		expect(leaked.code).toBe("BLOCKED");
		expect(leaked).not.toHaveProperty("price");
	});
	it("treats watch, midnight and lease expiry as exclusive and rejects simulations", () => {
		expect(altered(3, { now: startAt }).code).toBe("EXPIRED");
		expect(altered(4, { now: startAt }).code).toBe("EXPIRED");
		expect(altered(4, { simulated: true }).code).toBe("INVALID_JOURNAL");
		expect(step(altered(3, { watchUntil: startAt - 1 }), events[4]).code).toBe(
			"EXPIRED",
		);
		expect(altered(7, { now: leaseUntil }).code).toBe("EXPIRED");
	});
	it("requires a confirmed change from the live owner and linked closure", () => {
		for (const patch of [
			{ previousOwner: "other" },
			{ owner },
			{ root: h("4") },
			{ confirmed: false },
			{ hash: h("7") },
		])
			expect(altered(5, patch).code).toBe("INVALID_JOURNAL");
		for (const patch of [
			{ owner },
			{ publications: 287 },
			{ decisions: 1151 },
			{ now: lastDueAt - 1 },
		])
			expect(altered(6, patch).code).toBe("INVALID_JOURNAL");
		expect(altered(7, { finishRoot: h("5") }).code).toBe("MISMATCH");
		for (const patch of [
			{ instances: 1 },
			{ owner },
			{ inFlight: 1 },
			{ alarm: now },
		])
			expect(altered(7, patch).code).toBe("UNCERTAIN");
	});
	it("keeps vetoes stable and fences new generations against slot and proof reuse", () => {
		for (let i = 0; i < events.length; i++) {
			const s = stateAt(i);
			const stopped = step(s, { type: "STOP", generation, now: 0 });
			expect(stopped.code).toBe("STOP");
			expect(step(stopped, events[i] as Event)).toBe(stopped);
		}
		for (const veto of [
			{ type: "HALT", code: "RATE_LIMIT" },
			{ type: "FAIL", code: "MISMATCH" },
		] as const) {
			const s = step(stateAt(3), { ...veto, now, generation });
			expect(s.code).toBe(veto.code);
			expect(step(s, events[3])).toBe(s);
			expect(step(s, { type: "RESET", now, generation })).toBe(s);
			const fresh = step(s, { type: "RESET", now, generation: 2 });
			expect(fresh.phase).toBe("idle");
			const locked = step(step(fresh, { ...events[0], now, generation: 2 }), {
				...events[1],
				now,
				generation: 2,
			});
			const qualify = { ...events[2], startedAt: now, generation: 2 };
			expect(step(locked, qualify).code).toBe("INVALID_PROOF");
			expect(step(locked, { ...qualify, qualificationHash: h("9") }).code).toBe(
				"CONFLICT",
			);
		}
	});
});
