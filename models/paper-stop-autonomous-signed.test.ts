import { describe, expect, it } from "vitest";
import { hash } from "./paper-stop-autonomous.fixture.js";
import {
	armed,
	closed,
	confirmed,
	dossier,
	finished,
	inspected,
	now,
	recovered,
	release,
} from "./paper-stop-autonomous-signed.fixture.js";
import {
	type AutonomousSignedDayEvent as Event,
	initialAutonomousSignedDay as init,
	resolveAutonomousSignedDay as step,
} from "./paper-stop-autonomous-signed.js";
import { STOP_DAY } from "./paper-stop-day.js";

const pending = step(init(), inspected),
	running = step(pending, confirmed),
	verifying = step(running, finished);
const { allocation } = inspected,
	{ evidence, manifest } = dossier;
describe("P2.1z8 signed DAY offline coordination", () => {
	it("rechecks the full inspection, candidate and calendar rather than a copied report", () => {
		expect(pending).toMatchObject({
			phase: "pending",
			hash: manifest.hash,
			configHash: dossier.configHash,
			transportHash: allocation.transportHash,
		});
		for (const patch of [
			{ generation: 2 },
			{ lastAt: now - 1 },
			{ code: "BLOCKED" },
			{ stage: null },
			{ stage: { ...release.stage, configHash: hash(111) } },
			{ workerVersion: "wrong" },
			{ missing: ["WATCH"] },
			{ validUntil: now },
			{ validUntil: manifest.watchUntil },
			{ consumed: [] },
			{ consumed: [dossier.challenge, dossier.challenge] },
			{ consumed: [dossier.challenge, hash(99)] },
		])
			expect(
				step(init(), {
					...inspected,
					release: { ...release, ...patch },
				} as Event).phase,
			).toBe("failed");
		for (const change of [
			{ verdict: "BLOCKED" },
			{ challenge: hash(9) },
			{ configHash: hash(9) },
			{ justifications: {} },
			{ manifest: { ...manifest, mode: "CONTINUOUS" } },
			{ manifest: { ...manifest, run: "SIM-PAPER-C" } },
			{ evidence: { ...evidence, receipts: evidence.receipts.slice(1) } },
			{ evidence: { ...evidence, remoteHash: hash(90) } },
			{ evidence: { ...evidence, stopDay: "RESERVED" } },
			{
				evidence: {
					...evidence,
					reservations: [
						{ archiveStart: manifest.startAt, lastDueAt: manifest.startAt },
					],
				},
			},
		])
			expect(
				step(init(), {
					...inspected,
					dossier: { ...dossier, ...change },
				} as Event).phase,
			).toBe("failed");
		expect(
			step(init(), { type: "INSPECTED", release, now } as Event).phase,
		).toBe("failed");
	});
	it("requires a closed shared allocation with matching lease, policy and validity", () => {
		for (const patch of [
			{ profile: "FIXED" },
			{ actualEgress: "x" },
			{ unitsPerMinute: 193 },
			{ verified: false },
			{ costsKnown: false },
			{ transportHash: "0".repeat(64) },
			{ validFrom: now + 1 },
			{ validUntil: manifest.leaseUntil - 1 },
			{ leaseUntil: manifest.leaseUntil - 1 },
			{ on429: "RETRY" },
		])
			expect(
				step(init(), {
					...inspected,
					allocation: { ...allocation, ...patch },
				} as Event).phase,
			).toBe("failed");
	});
	it("only accepts the exact confirmed first ARM head before the exclusive deadline", () => {
		expect(running.phase).toBe("running");
		expect(
			step(pending, { ...confirmed, now: STOP_DAY.startAt - 1 }).phase,
		).toBe("running");
		expect(step(pending, { ...confirmed, now: STOP_DAY.startAt }).code).toBe(
			"EXPIRED",
		);
		for (const e of [
			{ ...confirmed, confirmed: false },
			{ ...confirmed, now: now - 1 },
			{ ...confirmed, head: { ...confirmed.head, seq: 2 } },
			{ ...confirmed, head: { ...confirmed.head, owner: "foreign" } },
			{ ...confirmed, head: { ...confirmed.head, root: hash(0) } },
		])
			expect(step(pending, e).phase).toBe("failed");
		for (const patch of [
			{ simulated: true },
			{ code: "SIMULATED" },
			{ mode: "CONTINUOUS" },
			{ hash: hash(4) },
			{ generation: 2 },
			{ lastAt: now + 1 },
			{ owner: "other" },
			{ leaseUntil: manifest.leaseUntil - 1 },
			{ summary: { ...armed.summary, books: 1 } },
		])
			expect(
				step(pending, {
					...confirmed,
					head: { ...confirmed.head, state: { ...armed, ...patch } },
				} as Event).phase,
			).toBe("failed");
	});
	it("distinguishes publication, sale and owner transfer advances; refuses stale or late owners", () => {
		const next = step(running, recovered);
		expect(next).toMatchObject({
			phase: "running",
			code: "RECOVERED",
			economicGeneration: 4,
			generation: 1,
			owner: "replacement",
		});
		const { head } = recovered;
		for (const patch of [
			{ generation: 2 },
			{ generation: 3 },
			{ generation: 5 },
			{ owner: armed.owner },
			{ token: {} },
			{ summary: { ...head.state.summary, sales: 0 } },
		])
			expect(
				step(running, {
					...recovered,
					head: { ...head, state: { ...head.state, ...patch } },
				} as Event).phase,
			).toBe("failed");
		expect(step(running, { ...recovered, now: head.state.dueAt! }).phase).toBe(
			"failed",
		);
		expect(step(next, recovered).phase).toBe("failed");
		expect(step(next, finished).phase).toBe("failed");
	});
	it("demands exact FINISH, complete ownerless successor and cleanup before lease/watch expiry", () => {
		expect(verifying.phase).toBe("verifying");
		expect(step(running, closed).phase).toBe("failed");
		expect(step(verifying, closed).phase).toBe("ended");
		for (const e of [
			{ ...closed, closed: false },
			{ ...closed, alarm: 0 },
			{ ...closed, confirmed: false },
			{ ...closed, now: armed.leaseUntil },
			{ ...closed, now: closed.head.state.watchUntil },
			{ ...closed, head: { ...closed.head, seq: closed.head.seq + 1 } },
			{ ...closed, head: { ...closed.head, owner: "former" } },
		])
			expect(step(verifying, e).phase).toBe("failed");
		const { head } = closed;
		for (const patch of [
			{ bookHash: hash(1000) },
			{ owner: "former" },
			{ generation: 2 },
			{ publishedAt: head.state.publishedAt! + 1 },
			{ summary: { ...head.state.summary, price: 200 } },
			{ summary: { ...head.state.summary, decisions: 1151 } },
		])
			expect(
				step(verifying, {
					...closed,
					head: { ...head, state: { ...head.state, ...patch } },
				}).phase,
			).toBe("failed");
	});
	it("keeps vetoes stable and reset fenced to a higher release generation and fresh challenge", () => {
		for (const code of [
			"RATE_LIMIT",
			"BUDGET",
			"INCOMPLETE",
			"CONFLICT",
			"WATCH_LOST",
			"UNCERTAIN",
		] as const) {
			const s = step(pending, { type: "HALT", now, code });
			expect(s).toMatchObject({ phase: "halted", code });
			expect(step(s, confirmed)).toBe(s);
		}
		const failed = step(running, {
			type: "FAIL",
			now,
			code: "INVALID_JOURNAL",
		});
		expect(step(failed, finished)).toBe(failed);
		expect(step(failed, { type: "RESET", now, generation: 1 })).toBe(failed);
		const reset = step(failed, { type: "RESET", now, generation: 2 });
		expect(reset.phase).toBe("idle");
		expect(
			step(reset, { ...inspected, release: { ...release, generation: 2 } })
				.phase,
		).toBe("failed");
		const challenge = hash(80);
		expect(
			step(reset, {
				...inspected,
				release: {
					...release,
					generation: 2,
					consumed: [dossier.challenge, challenge],
				},
				dossier: { ...dossier, challenge },
			}).phase,
		).toBe("pending");
	});
	it("never exposes a command, signature, allocation, economic position or proof in the coordination state", () => {
		for (const s of [pending, running, verifying, step(verifying, closed)]) {
			expect(Object.isFrozen(s)).toBe(true);
			expect(JSON.stringify(s)).not.toMatch(
				/manifest|justifications|receipts|positions|claims|authenticated|signature|allocation/,
			);
		}
		for (const event of [
			{ type: "ARM", now },
			{ type: "FAIL", now, code: "free text" },
			{ ...inspected, authenticated: true },
			null,
		])
			expect(step(init(), event as Event).phase).toBe("failed");
	});
});
