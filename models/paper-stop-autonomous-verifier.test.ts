import { expect, it } from "vitest";
import { earlyVerifierSample as sample } from "./paper-stop-autonomous-verifier.fixture.js";
import {
	type EarlyVerifierRole,
	earlyVerifierReplayHash,
	inspectEarlyProjection as inspect,
	earlyVerifierRoles as roles,
} from "./paper-stop-autonomous-verifier.js";

const other = "f".repeat(64),
	zero = "0".repeat(64);
function reject(role: EarlyVerifierRole, ...patches: object[]) {
	const { projection, asOf } = sample(role);
	for (const patch of patches)
		expect(
			inspect(role, { ...projection, ...patch }, asOf),
			Object.keys(patch).join(","),
		).toBe("BLOCKED");
}

it("L1_ROLES: only the nine diagnostic roles, not human issuers, are addressable", () => {
	expect(roles).toEqual([
		"COMMAND",
		"REMOTE",
		"CALENDAR",
		"PILOT",
		"ARTIFACT",
		"NUMERIC_PARITY",
		"WATCH",
		"BUDGET",
		"OBSERVER",
	]);
	expect(Object.isFrozen(roles)).toBe(true);
	const { projection, asOf } = sample("COMMAND");
	for (const role of [
		"AUDITOR",
		"STOP",
		"APPROVAL",
		"constructor",
		"__proto__",
		"command",
		null,
		{},
		1,
	])
		expect(inspect(role, projection, asOf)).toBe("BLOCKED");
});
it.each(roles)(
	"L1_ROLES: %s fresh deterministic fixture, closed shape and cross-role isolation",
	(role) => {
		const message = sample(role),
			{ projection: p, asOf } = message;
		expect(message).toStrictEqual({
			role,
			domain: "P2.1z10l-v1",
			projection: p,
			asOf,
		});
		const before = JSON.stringify(message);
		expect(inspect(role, p, asOf)).toBe("CONSISTENT");
		expect(inspect(role, JSON.parse(before).projection, asOf)).toBe(
			"CONSISTENT",
		);
		expect(JSON.stringify(message)).toBe(before);
		expect(message).toStrictEqual(sample(role));
		for (const other of roles)
			if (other !== role) expect(inspect(other, p, asOf)).toBe("BLOCKED");
		for (const key of Object.keys(p)) {
			const copy = { ...p };
			Reflect.deleteProperty(copy, key);
			expect(inspect(role, copy, asOf), key).toBe("BLOCKED");
		}
		reject(
			role,
			{ signature: other },
			{ challenge: other },
			{ run: "PAPER-C-20270131-v1" },
			{ challengeHash: zero },
			{ qualificationHash: p.challengeHash },
			{ manifestHash: "not-a-hash" },
			{ qualifiedAt: p.qualifiedAt + 1 },
			{ issuedAt: p.issuedAt - 1 },
		);
	},
);
it("L1_ROLES: snapshot omits no check by inheriting fields, hiding properties or invoking accessors", () => {
	const { projection: p, asOf } = sample("REMOTE");
	let called = false;
	const getter = Object.defineProperty({ ...p }, "remoteHash", {
		get() {
			called = true;
			return p.remoteHash;
		},
	});
	const broken = new Proxy(p, {
		ownKeys() {
			throw Error("private");
		},
	});
	for (const value of [
		null,
		undefined,
		1,
		"",
		[],
		Object.create(p),
		getter,
		broken,
		{ ...p, [Symbol()]: true },
		Object.defineProperty({ ...p }, "key", { value: "extra" }),
	])
		expect(inspect("REMOTE", value, asOf)).toBe("BLOCKED");
	expect(called).toBe(false);
});
it("L1_ROLES: remote report and inner replay pins are not interchangeable; UTC window includes issue, excludes S", () => {
	const { projection: p, asOf } = sample("REMOTE");
	const start = p.issuedAt + 1800000;
	expect(earlyVerifierReplayHash).toBe(
		"7a7d15a78611eb77277a5bd909a259a8f5b69f4c3111305105b0212ef0bbf50e",
	);
	reject(
		"REMOTE",
		{ remoteHash: p.replayHash },
		{ replayHash: p.remoteHash },
		{ verdict: "UNVERIFIED" },
		{ issuedAt: asOf + 1 },
		{ issuedAt: p.issuedAt + 0.5 },
	);
	for (const at of [
		p.issuedAt - 1,
		start,
		start + 1,
		asOf + 0.5,
		NaN,
		Infinity,
		"0",
	])
		expect(inspect("REMOTE", p, at)).toBe("BLOCKED");
	for (const at of [p.issuedAt, p.issuedAt + 1, start - 1])
		expect(inspect("REMOTE", p, at)).toBe("CONSISTENT");
});
it("L1_ROLES: COMMAND requires each complete receipt and distinct envelope, issuer and gate; dates cover the lease", () => {
	const { projection: p, asOf } = sample("COMMAND");
	const [a, b, ...rest] = p.receipts;
	const replace = (patch: object) => ({
		receipts: [{ ...a, ...patch }, b, ...rest],
	});
	for (const patch of [
		{ gate: b!.gate, digest: b!.digest },
		{ gate: "OBSERVER" },
		{ issuer: b!.issuer },
		{ issuer: " " },
		{ digest: other },
		{ run: "wrong" },
		{ hash: other },
		{ verifiedAt: p.issuedAt - 1 },
		{ verifiedAt: asOf + 1 },
		{ expiresAt: a!.expiresAt - 1 },
		{ origin: "PRIVATE_VERIFIED" },
	])
		reject("COMMAND", replace(patch));
	reject(
		"COMMAND",
		{ commandHash: other },
		{ expectedCommandHash: other },
		{ receipts: rest },
		{ receipts: Array(6) },
		{ envelopeHashes: sample("OBSERVER").projection.expected.proofHashes },
		{
			...replace({ digest: b!.digest }),
			envelopeHashes: { ...p.envelopeHashes, [a!.gate]: b!.digest },
		},
	);
	expect(
		inspect("COMMAND", { ...p, ...replace({ verifiedAt: asOf }) }, asOf),
	).toBe("CONSISTENT");
	expect(
		inspect("COMMAND", { ...p, receipts: [...p.receipts].reverse() }, asOf),
	).toBe("CONSISTENT");
});
it("L1_ROLES: CALENDAR applies the planner to all declared reservations including both collision boundaries", () => {
	const { projection: p, asOf } = sample("CALENDAR");
	const archive = p.startAt - 200 * 300000;
	reject(
		"CALENDAR",
		{ startAt: p.startAt + 1 },
		{ leaseUntil: p.leaseUntil - 1 },
		{ exception: "none" },
		{ embargo: false },
		{ complete: false },
		{ stopDay: "RELEASED" },
		{ reservations: [{ archiveStart: 0, lastDueAt: archive }] },
		{ reservations: [{ archiveStart: p.leaseUntil, lastDueAt: p.leaseUntil }] },
		{ reservations: Array(129).fill(p.reservations[0]) },
		{ reservations: [{ ...p.reservations[0], raw: true }] },
	);
	expect(
		inspect(
			"CALENDAR",
			{ ...p, reservations: [{ archiveStart: 0, lastDueAt: archive - 1 }] },
			asOf,
		),
	).toBe("CONSISTENT");
});
it("L1_ROLES: PILOT must be exclusive, first and bound to this run", () => {
	reject(
		"PILOT",
		{ registryRun: "other" },
		{ pilot: "MATCH" },
		{ priorSessions: 1 },
		{ concurrentSessions: 1 },
		{ concurrentSessions: false },
		{ exclusive: false },
	);
});
it("L1_ROLES: ARTIFACT rejects mismatched or equally invalid identities, dimensions and schema", () => {
	const { target } = sample("ARTIFACT").projection;
	for (const patch of [
		{ controlVersion: target.workerVersion },
		{ workerVersion: "x" },
		{ image: "latest" },
		{ size: "standard-2" },
		{ configHash: target.codeHash },
		{ codeHash: zero },
		{ schema: 2 },
		{ extra: true },
	])
		reject("ARTIFACT", {
			target: { ...target, ...patch },
			observed: { ...target, ...patch },
		});
	reject(
		"ARTIFACT",
		{ observed: { ...target, codeHash: other } },
		{
			observed: {
				...target,
				workerVersion: target.controlVersion,
				controlVersion: target.workerVersion,
			},
		},
	);
});
it("L1_ROLES: NUMERIC_PARITY requires equality on target and the exact policy oracle", () => {
	reject(
		"NUMERIC_PARITY",
		{ target: false },
		{ calculationHash: other },
		{ referenceHash: other },
		{ calculationHash: zero, referenceHash: zero },
		{ oracleSha256: other },
	);
});
it("L1_ROLES: WATCH accepts 1999 ms but not 2000, regression, future ACK or stale watch", () => {
	const { asOf, projection: p } = sample("WATCH");
	reject(
		"WATCH",
		{ alertTested: false },
		{ independent: false },
		{ alertAt: asOf - 2000 },
		{ ackAt: asOf + 1 },
		{ ackAt: p.alertAt - 1 },
		{ watchUntil: asOf },
		{ watchUntil: asOf + 300001 },
	);
	for (const watchUntil of [asOf + 1, asOf + 300000])
		expect(inspect("WATCH", { ...p, watchUntil }, asOf)).toBe("CONSISTENT");
});
it("L1_ROLES: BUDGET compares separate shared evidence, profile, coverage, cost and EARLY target", () => {
	const { projection: p, asOf } = sample("BUDGET");
	reject(
		"BUDGET",
		{ observed: p.proof, proof: p.proof },
		{ manifestHash: other },
		{ target: { ...p.target, hash: other } },
		{ observed: { ...p.observed, transportHash: other } },
	);
	for (const patch of [
		{ validFrom: asOf + 1 },
		{ validUntil: p.target.leaseUntil - 1 },
		{ totalCost: p.target.costLimit + 1 },
		{ fallback: true },
		{ unitsPerMinute: 193 },
		{ guaranteed: true },
		{ extra: true },
	])
		reject("BUDGET", {
			proof: { ...p.proof, ...patch },
			observed: { ...p.observed, ...patch },
		});
});
it("L1_ROLES: OBSERVER checks inner proofs, matching identities, flags, reservations and budget as of the observation", () => {
	const { projection: p, asOf } = sample("OBSERVER"),
		o = p.observed;
	reject(
		"OBSERVER",
		{ privateChannel: false },
		{ exclusive: false },
		{ unchanged: false },
		{ available: false },
		{ observedAt: p.issuedAt - 1 },
		{ observedAt: asOf + 1 },
		{ watchUntil: asOf },
		{ watchUntil: p.observedAt + 300001 },
	);
	for (const patch of [
		{ qualificationHash: other },
		{ manifestHash: other },
		{ challengeHash: other },
		{ run: "wrong" },
		{ workerVersion: o.controlVersion },
		{ proofHashes: sample("COMMAND").projection.envelopeHashes },
		{ proofHashes: { ...o.proofHashes, WATCH: other } },
		{ proofHashes: {} },
		{ reservations: [] },
		{ budget: { ...o.budget, totalCost: 11 } },
		{ extra: true },
	])
		reject("OBSERVER", { observed: { ...o, ...patch } });
	const future = { ...o.budget, validFrom: p.observedAt + 1 };
	reject("OBSERVER", {
		expected: { ...o, budget: { ...future } },
		observed: { ...o, budget: { ...future } },
	});
	expect(
		inspect("OBSERVER", { ...p, observedAt: asOf, watchUntil: asOf + 1 }, asOf),
	).toBe("CONSISTENT");
});
