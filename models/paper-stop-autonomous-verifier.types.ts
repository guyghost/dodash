import type { AutonomousReceipt } from "./paper-stop-autonomous-admission.js";
import type { EarlyReservation } from "./paper-stop-autonomous-early.types.js";
import type {
	AutonomousNetworkTarget,
	AutonomousSharedNetworkObservation,
} from "./paper-stop-autonomous-network-budget.js";

type Hashes = Record<AutonomousReceipt["gate"], string>;
type Session = {
	run: string;
	qualificationHash: string;
	challengeHash: string;
	manifestHash: string;
};
type Versions = { workerVersion: string; controlVersion: string };
type Artifact = Versions & {
	image: string;
	codeHash: string;
	configHash: string;
	schema: number;
	size: string;
};
type Target = AutonomousNetworkTarget & { qualifiedAt: number };
type Budget = AutonomousSharedNetworkObservation & { qualifiedAt: number };
type Observation = Session &
	Versions & {
		proofHashes: Hashes;
		reservations: readonly EarlyReservation[];
		budget: Budget;
	};
export type EarlyVerifierFields = {
	COMMAND: {
		commandHash: string;
		expectedCommandHash: string;
		receipts: readonly Pick<
			AutonomousReceipt,
			"gate" | "issuer" | "run" | "hash" | "digest" | "verifiedAt" | "expiresAt"
		>[];
		envelopeHashes: Hashes;
	};
	REMOTE: { remoteHash: string; replayHash: string; verdict: string };
	CALENDAR: {
		reservations: readonly EarlyReservation[];
		complete: boolean;
		startAt: number;
		leaseUntil: number;
		embargo: boolean;
		exception: string;
		stopDay: string;
	};
	PILOT: {
		registryRun: string;
		pilot: string;
		priorSessions: number;
		concurrentSessions: number;
		exclusive: boolean;
	};
	ARTIFACT: { target: Artifact; observed: Artifact };
	NUMERIC_PARITY: {
		target: boolean;
		calculationHash: string;
		referenceHash: string;
		oracleSha256: string;
	};
	WATCH: {
		independent: boolean;
		alertTested: boolean;
		alertAt: number;
		ackAt: number;
		watchUntil: number;
	};
	BUDGET: { target: Target; proof: Budget; observed: Budget };
	OBSERVER: {
		expected: Observation;
		observed: Observation;
		observedAt: number;
		privateChannel: boolean;
		available: boolean;
		exclusive: boolean;
		unchanged: boolean;
		watchUntil: number;
	};
};
export type EarlyVerifierRole = keyof EarlyVerifierFields;
export type EarlyVerifierProjection<R extends EarlyVerifierRole> = Session & {
	qualifiedAt: number;
	issuedAt: number;
} & EarlyVerifierFields[R];
