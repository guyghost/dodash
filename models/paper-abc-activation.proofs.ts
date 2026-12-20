import {
	ABC_PILOT,
	initialPaperAbcPilot,
	type PilotGate,
	pilotCandidate,
	resolvePaperAbcPilot,
} from "./paper-abc-pilot.js";

export const ABC_REHEARSAL_ID = "LOCAL-ABC-20270202-v1";
export const rehearsalCandidateSha256 =
	"0177ac383a6db9d61f221d19b160416fb0a649e9ed234ce8db322be27c8d9bad";
// Distinguishes injected local fixtures from JSON, never authenticates a private service.
const marker = Symbol.for("dodash.abc.local-rehearsal.v1");
export type ActivationArtifact = {
	runId: string;
	target: string;
	candidateSha256: string;
	codeSha256: string;
	dependenciesSha256: string;
	engineSha256: string;
	numericProfile: string;
	schema: number;
};
export type ActivationReceipt = {
	gate: PilotGate;
	id: string;
	artifact: ActivationArtifact;
	verifiedAt: number;
	expiresAt: number;
	claims: Record<string, number | string | boolean>;
};
export type ActivationDossier = {
	candidate: typeof ABC_PILOT;
	artifact: ActivationArtifact;
	receipts: ActivationReceipt[];
	[key: symbol]: true;
};
export type ActivationSeal = {
	key: string;
	verifiedAt: number;
	expiresAt: number;
};
const gates = initialPaperAbcPilot().missing;
const required = {
	MANIFEST: { binary: true, dependencies: true, profile: true },
	NUMERIC_PARITY: {
		oracleSha256: ABC_PILOT.oracleSha256,
		lots: 144,
		indicators: ABC_PILOT.indicators,
		exact: true,
		rounded: false,
		targetEngine: true,
	},
	WATCH: { independent: true, incidentThenRecovery: true },
	STOP: { durable: true, preTransactionVeto: true },
	BUDGET: { lots: ABC_PILOT.count, limits: true, cost: true },
};
function exactFields(value: object, expected: object) {
	return (
		!!value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === Object.keys(expected).length &&
		Object.entries(expected).every(
			([k, v]) => Object.hasOwn(value, k) && Reflect.get(value, k) === v,
		)
	);
}
function digest(value: string) {
	return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function validTime(value: number) {
	return Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
}

export function checkActivationProofs(
	dossier: ActivationDossier,
	now: number,
):
	| ActivationSeal
	| "INVALID_CONFIG"
	| "MISSING_EVIDENCE"
	| "EXPIRED"
	| "NOT_AUTHORIZED" {
	const missing = "MISSING_EVIDENCE";
	if (!dossier || !Object.hasOwn(dossier, marker) || dossier[marker] !== true)
		return "NOT_AUTHORIZED";
	const { candidate: manifest, artifact, receipts } = dossier;
	const previous = resolvePaperAbcPilot({
		manifest,
		now,
		previous: initialPaperAbcPilot(),
		event: "PREPARE",
	});
	if (!manifest || previous.state !== "checking") return "INVALID_CONFIG";
	if (!artifact) return missing;
	if (artifact.runId !== ABC_REHEARSAL_ID || artifact.target !== "LOCAL_SQLITE")
		return "NOT_AUTHORIZED";
	if (now >= ABC_PILOT.startAt) return "EXPIRED";
	const { codeSha256, dependenciesSha256, engineSha256 } = artifact;
	if (
		![codeSha256, dependenciesSha256, engineSha256].every(digest) ||
		!exactFields(artifact, {
			runId: ABC_REHEARSAL_ID,
			target: "LOCAL_SQLITE",
			candidateSha256: rehearsalCandidateSha256,
			codeSha256,
			dependenciesSha256,
			engineSha256,
			numericProfile: ABC_PILOT.numericProfile,
			schema: ABC_PILOT.schema,
		})
	)
		return missing;
	if (!Array.isArray(receipts) || receipts.length !== gates.length)
		return missing;
	const ids = new Set<string>();
	const verified: Partial<Record<PilotGate, string>> = {};
	let verifiedAt = 0,
		expiresAt = ABC_PILOT.startAt;
	const bound: ActivationReceipt[] = [];
	for (const gate of gates) {
		const receipt = receipts.find((r) => r?.gate === gate);
		if (!receipt) return missing;
		const { id, verifiedAt: at, expiresAt: expiry, claims } = receipt;
		if (
			typeof id !== "string" ||
			!id.trim() ||
			ids.has(id) ||
			!exactFields(receipt.artifact, artifact) ||
			!exactFields(receipt, {
				id,
				gate,
				verifiedAt: at,
				expiresAt: expiry,
				claims,
				artifact: receipt.artifact,
			}) ||
			!validTime(at) ||
			!validTime(expiry) ||
			at > now ||
			expiry <= at
		)
			return missing;
		if (now >= expiry) return "EXPIRED";
		if (gate === "APPROVAL") {
			if (
				at < verifiedAt ||
				!exactFields(claims, {
					human: true,
					approved: rehearsalReceiptKey(bound),
				})
			)
				return missing;
		} else if (!exactFields(claims, required[gate])) return missing;
		ids.add(id);
		bound.push(receipt);
		verified[gate] = codeSha256;
		verifiedAt = Math.max(verifiedAt, at);
		expiresAt = Math.min(expiresAt, expiry);
	}
	// Internal projection into P1.9 only. No reusable private credential escapes this function.
	const pilot = resolvePaperAbcPilot({
		manifest,
		now,
		previous,
		event: "CHECKED",
		evidence: {
			origin: "PRIVATE_VERIFIED",
			candidate: pilotCandidate,
			artifactHash: codeSha256,
			verifiedAt,
			expiresAt,
			gates: verified,
		},
	});
	return pilot.state === "ready"
		? { key: rehearsalReceiptKey(bound), verifiedAt, expiresAt }
		: missing;
}

// Flat records only: ordering of SQL columns and returned receipts is irrelevant.
function ordered(fields: object) {
	return Object.entries(fields).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
}
export function rehearsalReceiptKey(receipts: ActivationReceipt[]) {
	return JSON.stringify(
		gates.flatMap((gate) =>
			receipts
				.filter((r) => r.gate === gate)
				.map((r) => [
					gate,
					r.id,
					ordered(r.artifact),
					r.verifiedAt,
					r.expiresAt,
					ordered(r.claims),
				]),
		),
	);
}
