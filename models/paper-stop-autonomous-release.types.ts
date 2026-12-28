import type {
	AutonomousEvidence,
	AutonomousManifest,
	AutonomousReceipt,
} from "./paper-stop-autonomous-admission.js";
export type ReleaseCandidate = Pick<
	AutonomousManifest,
	"mode" | "run" | "policy" | "startAt" | "image" | "codeHash" | "qualifiedAt"
> &
	Readonly<{ configHash: string }>;
export type ReleaseQualification = Readonly<
	| {
			verdict: "MATCH";
			profile: string;
			origin: "PRIVATE_REPLAY";
			cronAt: number;
			remoteHash: string;
			exportHash: string;
			sqliteSha256: string;
			root: string;
			sealHash: string;
			finalBookHash: string;
			firstReadAt: number;
			secondReadAt: number;
	  }
	| { verdict: "MISMATCH" | "BLOCKED"; remoteHash: null }
>;
export type ReleaseStage = Pick<
	ReleaseCandidate,
	"codeHash" | "image" | "configHash"
> &
	Readonly<{ rollbackHash: string; buildHash: string; testsHash: string }>;
export type ReleaseDeployment = ReleaseStage &
	Readonly<{
		workerVersion: string;
		origin: "PRIVATE_VERIFIED";
		approved: boolean;
		bindings: boolean;
		triggers: number;
		routes: number;
		instances: number;
	}>;
export type ReleaseDossier = Readonly<{
	verdict: "READY" | "BLOCKED" | "DISABLED";
	challenge: string;
	configHash: string;
	manifest: AutonomousManifest;
	evidence: AutonomousEvidence;
	justifications: Readonly<Partial<Record<AutonomousReceipt["gate"], string>>>;
}>;
export type ReleaseFailure =
	"INVALID_CONFIG" | "INVALID_TIME" | "INVALID_PROOF" | "MISMATCH" | "EXPIRED";
export type ReleaseMissing =
	| "CANDIDATE"
	| "QUALIFICATION"
	| "STAGED"
	| "DEPLOYED"
	| "DOSSIER"
	| "CALENDAR"
	| AutonomousReceipt["gate"];
export type PaperStopAutonomousReleaseEvent = Readonly<
	{ now: number; generation: number } & (
		| { type: "PREPARE"; candidate: ReleaseCandidate | null }
		| { type: "QUALIFICATION"; proof: ReleaseQualification | null }
		| { type: "STAGED"; proof: ReleaseStage | null }
		| { type: "DEPLOYED"; proof: ReleaseDeployment | null }
		| { type: "INSPECT"; proof: ReleaseDossier | null }
		| { type: "STOP" | "UNCERTAIN" | "RESET" }
		| { type: "FAIL"; code: ReleaseFailure }
	)
>;
export type PaperStopAutonomousReleaseReport = Readonly<{
	status:
		| "idle"
		| "checking"
		| "qualified"
		| "staged"
		| "dormant"
		| "failed"
		| "halted";
	code:
		| "DISABLED"
		| "BLOCKED"
		| "VERIFIED"
		| "STOP"
		| "UNCERTAIN"
		| ReleaseFailure;
	missing: readonly ReleaseMissing[];
}>;
export type PaperStopAutonomousReleaseState = PaperStopAutonomousReleaseReport &
	Readonly<{
		generation: number;
		lastAt: number;
		candidate: ReleaseCandidate | null;
		stage: ReleaseStage | null;
		workerVersion: string | null;
		validUntil: number | null;
		consumed: readonly string[];
	}>;
