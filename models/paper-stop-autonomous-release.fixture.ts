import { hash } from "./paper-stop-autonomous.fixture.js";
import {
	type AutonomousEvidence,
	type AutonomousManifest,
	autonomousGates,
	autonomousPolicy,
} from "./paper-stop-autonomous-admission.js";
import type { ReleaseDossier } from "./paper-stop-autonomous-release.types.js";
import { STOP_DAY } from "./paper-stop-day.js";
export const now = Date.UTC(2026, 11, 27),
	base = { now, generation: 1 },
	artifact = {
		image: `sha256:${hash(1)}`,
		codeHash: hash(2),
		configHash: hash(3),
	};
export const prepare = {
	...base,
	type: "PREPARE",
	candidate: {
		...artifact,
		mode: "DAY",
		run: "PAPER-C-20270131-v1",
		policy: autonomousPolicy,
		startAt: STOP_DAY.startAt,
	},
} as const;
// Projection synthétique de test ; aucun accès aux bases ni aux signatures.
export const qualify = {
	...base,
	type: "QUALIFICATION",
	proof: {
		origin: "PRIVATE_REPLAY",
		verdict: "MATCH",
		profile: "clock-remote-checkpoint",
		cronAt: 1798302060000,
		remoteHash:
			"0391755a0a6477292159a5ed1abbc081ade373d0a45a2522e2d44f57a74b9ecc",
		exportHash:
			"a7f2282242c96d921ae623273ac7492806da9b2bfe5c927efec1be37e0ab8b70",
		sqliteSha256:
			"d117c3e33a99f235509de64c17a224142de7838cd6757a36931c939838a8aba3",
		root: "9ce16f7378f56ee135d6248cf4f21eb9ed6a77084e6a695c18ecfea57dbbbc17",
		sealHash:
			"7c93a149f8037f1b9fe00ac4f8ba9814b9d69eda9890d7e930342978bae053dd",
		finalBookHash:
			"bf45c7b9100c9b03d025b6fbfc5f4c1fdfef6e16441d79978907b4a43937077f",
		firstReadAt: 1798304783081,
		secondReadAt: 1798304790488,
	},
} as const;
export const stage = {
	...base,
	type: "STAGED",
	proof: {
		...artifact,
		rollbackHash: hash(4),
		buildHash: hash(5),
		testsHash: hash(6),
	},
} as const;
export const deploy = {
	...base,
	type: "DEPLOYED",
	proof: {
		...stage.proof,
		workerVersion: "7d626d84-2c77-48ac-b1b4-018804198300",
		origin: "PRIVATE_VERIFIED",
		approved: true,
		bindings: true,
		triggers: 0,
		routes: 0,
		instances: 0,
	},
} as const;
const m: AutonomousManifest = {
	enabled: true,
	mode: "DAY",
	run: prepare.candidate.run,
	owner: "owner",
	hash: hash(7),
	workerVersion: deploy.proof.workerVersion,
	image: artifact.image,
	codeHash: artifact.codeHash,
	policy: autonomousPolicy,
	startAt: STOP_DAY.startAt,
	watchUntil: now + 300000,
	leaseUntil: STOP_DAY.endAt + 120000,
	costLimit: 12,
};
const claims = {
	ARTIFACT: {
		workerVersion: m.workerVersion,
		image: m.image,
		codeHash: m.codeHash,
		schema: m.policy.schema,
	},
	NUMERIC_PARITY: {
		target: true,
		exact: true,
		oracleSha256: m.policy.oracleSha256,
	},
	WATCH: { independent: true, alertTested: true },
	STOP: { independent: true, durable: true },
	BUDGET: {
		weighted: true,
		shared: true,
		costLimit: m.costLimit,
		parallel: true,
	},
	APPROVAL: { human: true, mode: m.mode, exclusive: true },
};
const evidence: AutonomousEvidence = {
	candidate: JSON.stringify(m),
	remote: "MATCH",
	remoteHash: qualify.proof.remoteHash,
	stopDay: "RELEASED",
	pilot: "UNVERIFIED",
	reservations: [],
	receipts: autonomousGates.map((gate, i) => ({
		gate,
		issuer: `issuer-${i}`,
		origin: "PRIVATE_VERIFIED",
		hash: m.hash,
		run: m.run,
		verifiedAt: now,
		expiresAt: m.leaseUntil,
		claims: claims[gate],
		digest: hash(i + 10),
	})),
};
export const dossier: ReleaseDossier = {
	verdict: "READY",
	challenge: hash(8),
	configHash: artifact.configHash,
	manifest: m,
	evidence,
	justifications: Object.fromEntries(
		evidence.receipts.map((r) => [r.gate, r.digest]),
	),
};
export const diagnose = { ...base, type: "INSPECT", proof: dossier } as const;
export const path = [prepare, qualify, stage, deploy, diagnose] as const;
