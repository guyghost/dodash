import type { ABC_PILOT } from "./paper-abc-pilot.js";

export type PilotGate =
	"MANIFEST" | "NUMERIC_PARITY" | "WATCH" | "STOP" | "BUDGET" | "APPROVAL";
// Only attestations already verified by an independent private control plane.
// The offline command has no such issuer, no ARM effect and no input for these.
export type PilotEvidence = {
	origin: "PRIVATE_VERIFIED" | "LOCAL_TEST";
	candidate: string;
	artifactHash: string;
	verifiedAt: number;
	expiresAt: number;
	gates: Partial<Record<PilotGate, string>>;
};
export type PilotState =
	"idle" | "checking" | "blocked" | "ready" | "failed" | "halted";
export type PilotResult = {
	state: PilotState;
	code:
		| "DISABLED"
		| "CHECKING"
		| "MISSING_EVIDENCE"
		| "INVALID_CONFIG"
		| "NOT_AUTHORIZED"
		| "READY"
		| "STOPPED";
	effect: "NONE" | "CHECK";
	missing: readonly PilotGate[];
	checkedAt: number | null;
	evidenceAt: number | null;
};
export type PilotSignal =
	| {
			type: "PREPARE" | "RECHECK" | "ARM" | "TICK" | "STOP";
			now: number;
			evidence?: PilotEvidence;
	  }
	| { type: "RESET"; now: number; human: boolean; reconciled: boolean };
export type PilotInput = {
	manifest: typeof ABC_PILOT | null;
	previous: PilotResult;
	now: number;
	event: PilotSignal["type"] | "CHECKED";
	evidence?: PilotEvidence;
	human?: boolean;
	reconciled?: boolean;
};
