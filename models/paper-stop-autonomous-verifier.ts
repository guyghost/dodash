import {
	autonomousGates,
	autonomousHash,
	autonomousId,
	autonomousPolicy,
	autonomousTime,
	autonomousWatch,
} from "./paper-stop-autonomous-admission.js";
import {
	type EarlyPlan,
	type EarlyReservation,
	planAutonomousEarly,
} from "./paper-stop-autonomous-early.js";
import {
	autonomousSharedProfile,
	autonomousBudgetSnapshot as snapshot,
} from "./paper-stop-autonomous-egress.js";
import { inspectAutonomousSharedNetwork } from "./paper-stop-autonomous-network-budget.js";
import { autonomousReleaseRemoteHash } from "./paper-stop-autonomous-release.js";
import type { EarlyVerifierRole } from "./paper-stop-autonomous-verifier.types.js";

export type * from "./paper-stop-autonomous-verifier.types.js";

export const earlyVerifierRoles = /* @__PURE__ */ Object.freeze([
	"COMMAND",
	"REMOTE",
	"CALENDAR",
	"PILOT",
	"ARTIFACT",
	"NUMERIC_PARITY",
	"WATCH",
	"BUDGET",
	"OBSERVER",
] as const satisfies readonly EarlyVerifierRole[]);
// Pin the private replay projection, separately from the release report digest.
export const earlyVerifierReplayHash =
	"7a7d15a78611eb77277a5bd909a259a8f5b69f4c3111305105b0212ef0bbf50e";
const session = "run qualificationHash challengeHash manifestHash";
const versions = "workerVersion controlVersion";
const target =
	"run hash workerVersion configHash leaseUntil costLimit qualifiedAt";
const fields: Record<EarlyVerifierRole, string> = {
	COMMAND: "commandHash expectedCommandHash receipts envelopeHashes",
	REMOTE: "remoteHash replayHash verdict",
	CALENDAR:
		"reservations complete startAt leaseUntil embargo exception stopDay",
	PILOT: "registryRun pilot priorSessions concurrentSessions exclusive",
	ARTIFACT: "target observed",
	NUMERIC_PARITY: "target calculationHash referenceHash oracleSha256",
	WATCH: "independent alertTested alertAt ackAt watchUntil",
	BUDGET: "target proof observed",
	OBSERVER:
		"expected observed observedAt privateChannel available exclusive unchanged watchUntil",
};
type Row = Record<string, unknown>;
const read = (value: unknown, names: string) =>
	snapshot(value, names.split(" "));
const time = (v: unknown): v is number =>
	typeof v === "number" && autonomousTime(v);
const hash = (v: unknown): v is string =>
	typeof v === "string" && autonomousHash(v);
const version = (v: unknown) =>
	typeof v === "string" &&
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
		v,
	);
const paired = (r: Row) =>
	version(r.workerVersion) &&
	version(r.controlVersion) &&
	r.workerVersion !== r.controlVersion;
const same = (a: Row, b: Row, names: string) =>
	names.split(" ").every((k) => a[k] === b[k]);
function hashes(value: unknown) {
	const r = snapshot(value, autonomousGates);
	return r &&
		Object.values(r).every(hash) &&
		new Set(Object.values(r)).size === autonomousGates.length
		? r
		: null;
}
// Snapshot bounded, dense arrays without invoking accessors or iterators on input.
function rows(value: unknown, names: string, max: number) {
	if (
		!Array.isArray(value) ||
		Object.getPrototypeOf(value) !== Array.prototype ||
		value.length > max ||
		Reflect.ownKeys(value).length !== value.length + 1
	)
		return null;
	const result: Row[] = [];
	for (let i = 0; i < value.length; i++) {
		const d = Object.getOwnPropertyDescriptor(value, i);
		const item =
			d?.enumerable && Object.hasOwn(d, "value") && read(d.value, names);
		if (!item) return null;
		result.push(item);
	}
	return result;
}
function calendar(value: unknown, plan: EarlyPlan) {
	const reservations = rows(value, "archiveStart lastDueAt", 128);
	if (
		!reservations ||
		planAutonomousEarly(
			plan.qualifiedAt,
			reservations as EarlyReservation[],
		) === "BLOCKED"
	)
		return null;
	return reservations;
}
function command(p: Row, plan: EarlyPlan, issuedAt: number, asOf: number) {
	const envelopes = hashes(p.envelopeHashes),
		receipts = rows(
			p.receipts,
			"gate issuer run hash digest verifiedAt expiresAt",
			autonomousGates.length,
		);
	if (
		!hash(p.commandHash) ||
		p.commandHash !== p.expectedCommandHash ||
		!envelopes ||
		receipts?.length !== autonomousGates.length
	)
		return false;
	const gates = new Set<string>(),
		issuers = new Set<string>();
	for (const r of receipts) {
		const { gate, issuer, verifiedAt, expiresAt } = r;
		if (
			typeof gate !== "string" ||
			!Object.hasOwn(envelopes, gate) ||
			gates.has(gate) ||
			typeof issuer !== "string" ||
			!autonomousId(issuer) ||
			issuers.has(issuer) ||
			r.run !== plan.run ||
			r.hash !== p.manifestHash ||
			r.digest !== envelopes[gate] ||
			!time(verifiedAt) ||
			verifiedAt < issuedAt ||
			verifiedAt > asOf ||
			!time(expiresAt) ||
			expiresAt < plan.leaseUntil
		)
			return false;
		gates.add(gate);
		issuers.add(issuer);
	}
	return true;
}
function artifact(p: Row) {
	const keys = `${versions} image codeHash configHash schema size`;
	const a = read(p.target, keys),
		b = read(p.observed, keys);
	return (
		a &&
		b &&
		p.target !== p.observed &&
		same(a, b, keys) &&
		paired(a) &&
		typeof a.image === "string" &&
		a.image.startsWith("sha256:") &&
		hash(a.image.slice(7)) &&
		hash(a.codeHash) &&
		hash(a.configHash) &&
		a.codeHash !== a.configHash &&
		a.schema === autonomousPolicy.schema &&
		a.size === "standard-4"
	);
}
function budget(p: Row, plan: EarlyPlan, asOf: number) {
	const t = read(p.target, target);
	return (
		t &&
		t.run === plan.run &&
		t.qualifiedAt === plan.qualifiedAt &&
		t.hash === p.manifestHash &&
		t.leaseUntil === plan.leaseUntil &&
		inspectAutonomousSharedNetwork(p.proof, t, p.observed, asOf).code ===
			"VERIFIED"
	);
}
function observer(p: Row, plan: EarlyPlan, issuedAt: number, asOf: number) {
	const { observedAt, watchUntil } = p;
	if (
		!time(observedAt) ||
		observedAt < issuedAt ||
		observedAt > asOf ||
		!time(watchUntil) ||
		watchUntil <= asOf ||
		!autonomousWatch(observedAt, watchUntil) ||
		p.privateChannel !== true ||
		p.available !== true ||
		p.exclusive !== true ||
		p.unchanged !== true ||
		p.expected === p.observed
	)
		return false;
	const keys = `${session} ${versions} proofHashes reservations budget`;
	const a = read(p.expected, keys),
		b = read(p.observed, keys);
	if (
		!a ||
		!b ||
		!same(a, p, session) ||
		!same(a, b, `${session} ${versions}`) ||
		!paired(a)
	)
		return false;
	const expected = hashes(a.proofHashes),
		actual = hashes(b.proofHashes);
	if (
		!expected ||
		!actual ||
		!autonomousGates.every((g) => expected[g] === actual[g])
	)
		return false;
	const left = calendar(a.reservations, plan),
		right = calendar(b.reservations, plan);
	if (
		!left ||
		!right ||
		left.length !== right.length ||
		!left.every((r, i) => same(r, right[i]!, "archiveStart lastDueAt"))
	)
		return false;
	const proof = snapshot(a.budget, [
		...target.split(" "),
		...Object.keys(autonomousSharedProfile),
		"transportHash",
		"validFrom",
		"validUntil",
		"totalCost",
	]);
	if (!proof || a.budget === b.budget) return false;
	const t = {
		run: plan.run,
		hash: p.manifestHash,
		workerVersion: a.workerVersion,
		configHash: proof.configHash,
		leaseUntil: plan.leaseUntil,
		costLimit: proof.costLimit,
		qualifiedAt: plan.qualifiedAt,
	};
	return (
		inspectAutonomousSharedNetwork(proof, t, b.budget, observedAt).code ===
		"VERIFIED"
	);
}
function consistent(role: EarlyVerifierRole, value: unknown, asOf: number) {
	const p = read(value, `${session} qualifiedAt issuedAt ${fields[role]}`);
	if (!p || !time(p.qualifiedAt) || !time(p.issuedAt)) return false;
	const { issuedAt, qualificationHash, manifestHash, challengeHash } = p;
	const plan = planAutonomousEarly(p.qualifiedAt, []);
	const ids = [qualificationHash, manifestHash, challengeHash];
	if (
		plan === "BLOCKED" ||
		p.run !== plan.run ||
		issuedAt < plan.startAt - 1800000 ||
		issuedAt > asOf ||
		asOf >= plan.startAt ||
		!ids.every(hash) ||
		new Set(ids).size !== 3
	)
		return false;
	switch (role) {
		case "COMMAND":
			return command(p, plan, issuedAt, asOf);
		case "REMOTE":
			return (
				p.remoteHash === autonomousReleaseRemoteHash &&
				p.replayHash === earlyVerifierReplayHash &&
				p.verdict === "MATCH"
			);
		case "CALENDAR":
			return (
				p.complete === true &&
				p.embargo === true &&
				p.exception === "P1.1b" &&
				p.stopDay === "RESERVED" &&
				p.startAt === plan.startAt &&
				p.leaseUntil === plan.leaseUntil &&
				calendar(p.reservations, plan) !== null
			);
		case "PILOT":
			return (
				p.registryRun === plan.run &&
				p.pilot === "UNVERIFIED" &&
				p.priorSessions === 0 &&
				p.concurrentSessions === 0 &&
				p.exclusive === true
			);
		case "ARTIFACT":
			return artifact(p);
		case "NUMERIC_PARITY":
			return (
				p.target === true &&
				hash(p.calculationHash) &&
				p.calculationHash === p.referenceHash &&
				p.oracleSha256 === autonomousPolicy.oracleSha256
			);
		case "WATCH":
			return (
				p.independent === true &&
				p.alertTested === true &&
				time(p.alertAt) &&
				time(p.ackAt) &&
				p.alertAt >= issuedAt &&
				p.ackAt >= p.alertAt &&
				p.ackAt <= asOf &&
				p.ackAt - p.alertAt < 2000 &&
				time(p.watchUntil) &&
				autonomousWatch(asOf, p.watchUntil)
			);
		case "BUDGET":
			return budget(p, plan, asOf);
		case "OBSERVER":
			return observer(p, plan, issuedAt, asOf);
	}
}
// Consistency of supplied values only. No origin, freshness or authorization claim.
export function inspectEarlyProjection(
	role: unknown,
	projection: unknown,
	asOf: unknown,
): "CONSISTENT" | "BLOCKED" {
	try {
		return typeof role === "string" &&
			Object.hasOwn(fields, role) &&
			time(asOf) &&
			consistent(role as EarlyVerifierRole, projection, asOf) === true
			? "CONSISTENT"
			: "BLOCKED";
	} catch {
		return "BLOCKED";
	}
}
