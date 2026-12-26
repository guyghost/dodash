import { describe, expect, it } from "vitest";
import { hash, owner } from "./paper-stop-autonomous.fixture.js";
import type {
	AutonomousEvidence,
	AutonomousManifest,
	AutonomousMode,
	AutonomousReceipt,
} from "./paper-stop-autonomous.js";
import {
	autonomousCalendar,
	autonomousGates,
	autonomousPolicy,
	initialPaperStopAutonomous,
	preparePaperStopAutonomous as prepare,
	resolvePaperStopAutonomous as step,
} from "./paper-stop-autonomous.js";
import { continuousStart, dayMs } from "./paper-stop-autonomous-admission.js";
import { STOP_DAY } from "./paper-stop-day.js";

function dossier(mode: AutonomousMode = "DAY") {
	const startAt = mode === "DAY" ? STOP_DAY.startAt : continuousStart,
		now = startAt - 1;
	const m: AutonomousManifest = {
		enabled: true,
		run:
			mode === "DAY" ? "PAPER-C-20270131-v1" : "PAPER-C-CONTINUOUS-20270311-v1",
		owner,
		mode,
		hash: hash(1),
		workerVersion: "v1",
		image: `sha256:${hash(2)}`,
		codeHash: hash(3),
		policy: autonomousPolicy,
		startAt,
		watchUntil: now + 300000,
		leaseUntil: startAt + dayMs + 300000,
		costLimit: 12,
	};
	const claims = {
		ARTIFACT: {
			workerVersion: m.workerVersion,
			image: m.image,
			codeHash: m.codeHash,
			schema: 1,
		},
		NUMERIC_PARITY: {
			target: true,
			exact: true,
			oracleSha256: STOP_DAY.oracleSha256,
		},
		WATCH: { independent: true, alertTested: true },
		STOP: { independent: true, durable: true },
		BUDGET: { weighted: true, shared: true, costLimit: 12, parallel: true },
		APPROVAL: { human: true, mode, exclusive: true },
	};
	const receipts: AutonomousReceipt[] = autonomousGates.map((gate, i) => ({
		gate,
		run: m.run,
		hash: m.hash,
		issuer: `private-${i}`,
		digest: hash(10 + i),
		origin: "PRIVATE_VERIFIED",
		verifiedAt: now,
		expiresAt: m.leaseUntil,
		claims: claims[gate],
	}));
	const evidence: AutonomousEvidence = {
		candidate: JSON.stringify(m),
		remote: "MATCH",
		remoteHash: hash(27),
		stopDay: "RELEASED",
		pilot: "MATCH",
		reservations: [],
		receipts,
	};
	return {
		type: "ARM",
		authenticated: true,
		now,
		manifest: m,
		evidence,
	} as const;
}
describe("P2.1z private launch admission", () => {
	const arm = dossier(),
		{ manifest: m, evidence: e, now } = arm;
	it("is disabled by default and blocks the actual unverified remote result or unauthenticated commands", () => {
		expect(prepare(null, null, now)).toBe("DISABLED");
		expect(prepare({ ...m, enabled: false }, e, now)).toBe("DISABLED");
		expect(prepare(m, null, now)).toBe("BLOCKED");
		expect(prepare(m, { ...e, remote: "UNVERIFIED" }, now)).toBe("BLOCKED");
		expect(
			step(initialPaperStopAutonomous(), { ...arm, authenticated: false }).code,
		).toBe("INVALID_CONFIG");
	});
	it("requires all six independent, current, private and manifest-bound gate receipts", () => {
		expect(prepare(m, e, now)).toBe("READY");
		expect(step(initialPaperStopAutonomous(), arm)).toMatchObject({
			simulated: false,
			code: "ARMED",
			status: "waiting",
		});
		for (const [i, r] of e.receipts.entries()) {
			expect(
				prepare(m, { ...e, receipts: e.receipts.filter((v) => v !== r) }, now),
			).toBe("BLOCKED");
			const other = e.receipts[(i + 1) % 6]!;
			for (const patch of [
				{ hash: hash(99) },
				{ run: "SIM-PAPER-C" },
				{ origin: "INJECTED" },
				{ gate: other.gate },
				{ digest: other.digest },
				{ issuer: other.issuer },
				{ verifiedAt: now + 1 },
				{ expiresAt: now },
				{ claims: {} },
			]) {
				const receipts = e.receipts.map((row) =>
					row === r ? ({ ...row, ...patch } as AutonomousReceipt) : row,
				);
				expect(prepare(m, { ...e, receipts }, now)).toBe("BLOCKED");
			}
		}
	});
	it("rejects changed artifact or thresholds and a launch at the first day millisecond", () => {
		expect(prepare({ ...m, image: `sha256:${hash(98)}` }, e, now)).toBe(
			"BLOCKED",
		);
		const changed = {
			...m,
			policy: { ...m.policy, publishMs: 120000 },
		} as unknown as AutonomousManifest;
		expect(
			prepare(changed, { ...e, candidate: JSON.stringify(changed) }, now),
		).toBe("BLOCKED");
		expect(prepare(m, e, m.startAt)).toBe("BLOCKED");
	});
	it("reserves warmup through last wake inclusively and requires explicit STOP_DAY release", () => {
		expect(prepare(m, { ...e, stopDay: "RESERVED" }, now)).toBe("BLOCKED");
		for (const at of [
			STOP_DAY.archiveStart,
			STOP_DAY.startAt,
			STOP_DAY.lastDueAt,
		])
			expect(
				prepare(
					m,
					{ ...e, reservations: [{ archiveStart: at, lastDueAt: at }] },
					now,
				),
			).toBe("BLOCKED");
		expect(
			autonomousCalendar("DAY", m.startAt, [
				{
					archiveStart: STOP_DAY.lastDueAt + 1,
					lastDueAt: STOP_DAY.lastDueAt + 2,
				},
			]),
		).toBe(true);
		expect(autonomousCalendar("DAY", m.startAt + dayMs)).toBe(false);
	});
	it("rejects continuous admission before March 11, without separate approval or with pilot receipts", () => {
		const c = dossier("CONTINUOUS");
		expect(autonomousCalendar("CONTINUOUS", continuousStart - dayMs)).toBe(
			false,
		);
		expect(autonomousCalendar("CONTINUOUS", continuousStart + 1)).toBe(false);
		expect(prepare(c.manifest, c.evidence, c.now)).toBe("READY");
		expect(
			prepare(c.manifest, { ...c.evidence, pilot: "UNVERIFIED" }, c.now),
		).toBe("BLOCKED");
		expect(prepare(c.manifest, e, c.now)).toBe("BLOCKED");
	});
});
