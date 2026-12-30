// Deterministic values for tests only. No signing material or admission packet.
import {
	autonomousGates,
	autonomousPolicy,
} from "./paper-stop-autonomous-admission.js";
import { planAutonomousEarly } from "./paper-stop-autonomous-early.js";
import { autonomousSharedProfile } from "./paper-stop-autonomous-egress.js";
import { autonomousReleaseRemoteHash } from "./paper-stop-autonomous-release.js";
import {
	type EarlyVerifierFields,
	type EarlyVerifierRole,
	earlyVerifierReplayHash,
} from "./paper-stop-autonomous-verifier.js";

const digest = (n: number) => n.toString(16).padStart(64, "0");
function hashes(offset: number) {
	return Object.fromEntries(
		autonomousGates.map((gate, i) => [gate, digest(offset + i)]),
	) as Record<(typeof autonomousGates)[number], string>;
}
export function earlyVerifierSample<R extends EarlyVerifierRole>(role: R) {
	const qualifiedAt = Date.UTC(2026, 11, 29, 22),
		plan = planAutonomousEarly(qualifiedAt, []);
	if (plan === "BLOCKED") throw Error("INVALID_FIXTURE");
	const { run, startAt, leaseUntil } = plan,
		issuedAt = startAt - 1800000,
		asOf = startAt - 60000,
		watchUntil = asOf + 240000;
	const session = {
		run,
		qualificationHash: digest(1),
		challengeHash: digest(2),
		manifestHash: digest(3),
	};
	const versions = {
		workerVersion: "75d62468-5485-4db8-8ed6-7f57d854c120",
		controlVersion: "a5ce16d8-b83e-4562-b278-aa6a58f236a3",
	};
	const artifact = {
		...versions,
		image: `sha256:${digest(4)}`,
		codeHash: digest(5),
		configHash: digest(6),
		schema: autonomousPolicy.schema,
		size: "standard-4",
	};
	const target = {
		run,
		qualifiedAt,
		hash: session.manifestHash,
		workerVersion: versions.workerVersion,
		configHash: artifact.configHash,
		leaseUntil,
		costLimit: 12,
	};
	const budget = {
		...target,
		...autonomousSharedProfile,
		validFrom: issuedAt,
		validUntil: leaseUntil,
		totalCost: 10,
		transportHash: digest(7),
	};
	const reservations = [
		{ archiveStart: leaseUntil + 1, lastDueAt: leaseUntil + 2 },
	];
	const observation = {
		...session,
		...versions,
		reservations,
		proofHashes: hashes(30),
		budget,
	};
	const envelopeHashes = hashes(20);
	const specific: EarlyVerifierFields = {
		COMMAND: {
			commandHash: digest(8),
			expectedCommandHash: digest(8),
			envelopeHashes,
			receipts: autonomousGates.map((gate) => ({
				gate,
				issuer: `test-${gate}`,
				run,
				hash: session.manifestHash,
				digest: envelopeHashes[gate],
				verifiedAt: issuedAt,
				expiresAt: leaseUntil,
			})),
		},
		REMOTE: {
			remoteHash: autonomousReleaseRemoteHash,
			replayHash: earlyVerifierReplayHash,
			verdict: "MATCH",
		},
		CALENDAR: {
			reservations,
			complete: true,
			startAt,
			leaseUntil,
			embargo: true,
			exception: "P1.1b",
			stopDay: "RESERVED",
		},
		PILOT: {
			registryRun: run,
			pilot: "UNVERIFIED",
			priorSessions: 0,
			concurrentSessions: 0,
			exclusive: true,
		},
		ARTIFACT: { target: artifact, observed: { ...artifact } },
		NUMERIC_PARITY: {
			target: true,
			calculationHash: digest(9),
			referenceHash: digest(9),
			oracleSha256: autonomousPolicy.oracleSha256,
		},
		WATCH: {
			independent: true,
			alertTested: true,
			alertAt: asOf - 1999,
			ackAt: asOf,
			watchUntil,
		},
		BUDGET: { target, proof: budget, observed: { ...budget } },
		OBSERVER: {
			expected: observation,
			observed: structuredClone(observation),
			observedAt: asOf - 60000,
			privateChannel: true,
			available: true,
			exclusive: true,
			unchanged: true,
			watchUntil,
		},
	};
	const projection = {
		...session,
		qualifiedAt,
		issuedAt,
		...specific[role],
	};
	return { domain: "P2.1z10l-v1", role, asOf, projection };
}
