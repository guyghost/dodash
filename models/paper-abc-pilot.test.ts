import { expect, it } from "vitest";
import {
	ABC_CONTINUOUS,
	resolvePaperAbcContinuous,
} from "./paper-abc-continuous.js";
import {
	ABC_PILOT as candidate,
	initialPaperAbcPilot,
	type PilotEvidence,
	type PilotInput,
	pilotCandidate,
	resolvePaperAbcPilot,
} from "./paper-abc-pilot.js";

const now = candidate.startAt - 60000;
const artifactHash = "a".repeat(64);
const evidence: PilotEvidence = {
	origin: "PRIVATE_VERIFIED",
	candidate: pilotCandidate,
	artifactHash,
	verifiedAt: now - 1,
	expiresAt: now + 10000,
	gates: {
		MANIFEST: artifactHash,
		NUMERIC_PARITY: artifactHash,
		WATCH: artifactHash,
		STOP: artifactHash,
		BUDGET: artifactHash,
		APPROVAL: artifactHash,
	},
};
const prepare: PilotInput = {
	manifest: candidate,
	previous: initialPaperAbcPilot(),
	now,
	event: "PREPARE",
};
function check(input: Partial<PilotInput> = {}) {
	const req = { ...prepare, ...input };
	const previous = resolvePaperAbcPilot(req);
	return resolvePaperAbcPilot({ ...req, previous, event: "CHECKED" });
}
it("V1: freeze calendar, distinct book identities and non-synthetic storage without enabling C2", () => {
	expect(candidate.startAt).toBe(Date.UTC(2027, 1, 2));
	expect(candidate.endAt).toBe(Date.UTC(2027, 2, 2));
	expect(candidate.count).toBe(8064);
	expect(new Set(Object.values(candidate.books)).size).toBe(3);
	expect(candidate.products).toEqual([
		"BTC-USD",
		"ETH-USD",
		"SOL-USD",
		"XRP-USD",
	]);
	expect(ABC_CONTINUOUS.transport).toBe("SYNTHETIC");
	expect(
		resolvePaperAbcContinuous({
			manifest: ABC_CONTINUOUS,
			control: { cursor: 0, state: "idle", stopped: false },
			now,
			event: "ARM",
		}).code,
	).toBe("PREFLIGHT_FAILED");
	expect(resolvePaperAbcPilot(prepare)).toMatchObject({
		state: "checking",
		effect: "CHECK",
	});
	expect(check({ manifest: null })).toMatchObject({
		state: "blocked",
		code: "MISSING_EVIDENCE",
	});
});
it("V1/V3: reject wrong mode, synthetic manifest, identity, strategy, calendar or shared books before checking", () => {
	for (const change of [
		ABC_CONTINUOUS,
		{ mode: "LIVE" },
		{ runId: "other" },
		{ version: "test" },
		{ transport: "SYNTHETIC" },
		{ startAt: now },
		{ count: 144 },
		{ archiveStart: now },
		{ products: [...candidate.products].reverse() },
		{ broker: { ...candidate.broker, feeBps: 0 } },
		{ arms: { ...candidate.arms, A: candidate.arms.C } },
		{ books: { ...candidate.books, B: candidate.books.A } },
		{ numericProfile: "rounded" },
		{ oracleSha256: artifactHash },
		{ extra: true },
	]) {
		expect(
			check({
				manifest: { ...candidate, ...change } as typeof candidate,
				evidence,
			}),
		).toMatchObject({
			state: "failed",
			code: "INVALID_CONFIG",
			effect: "NONE",
		});
	}
});
it("V1: synthetic, expired, future, late and wrong-version proofs cannot remove any gate", () => {
	for (const change of [
		{ origin: "LOCAL_TEST" as const },
		{ candidate: JSON.stringify(ABC_CONTINUOUS) },
		{ expiresAt: now },
		{ verifiedAt: now + 1 },
		{ artifactHash: "bad" },
	])
		expect(
			check({ evidence: { ...evidence, ...change } }).missing,
		).toHaveLength(6);
	expect(
		check({
			now: candidate.startAt,
			evidence: { ...evidence, expiresAt: candidate.endAt },
		}).state,
	).toBe("blocked");
	expect(check({ now: NaN }).state).toBe("failed");
});
it("V1: each independently verified gate must bind the very same artifact; ready remains inert", () => {
	for (const key of Object.keys(evidence.gates)) {
		const partial = {
			...evidence,
			gates: { ...evidence.gates, [key]: "b".repeat(64) },
		};
		const blocked = check({ evidence: partial });
		expect(blocked).toMatchObject({
			state: "blocked",
			missing: [key],
			effect: "NONE",
		});
		expect(
			resolvePaperAbcPilot({
				...prepare,
				previous: blocked,
				event: "RECHECK",
				evidence,
			}),
		).toEqual(blocked);
		const ready = check({
			previous: blocked,
			event: "RECHECK",
			evidence: { ...evidence, verifiedAt: now },
		});
		expect(ready).toMatchObject({
			state: "ready",
			code: "READY",
			effect: "NONE",
			missing: [],
		});
		for (const at of [now, candidate.startAt, candidate.endAt])
			expect(
				resolvePaperAbcPilot({
					...prepare,
					now: at,
					previous: ready,
					event: "ARM",
					evidence,
				}),
			).toMatchObject({ code: "NOT_AUTHORIZED", effect: "NONE" });
	}
});
