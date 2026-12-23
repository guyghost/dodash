import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";

type Step<R extends 12 | 13> = Readonly<{
	revision: R;
	positions: Readonly<Record<string, Position | null>>;
	fingerprint: string;
	elapsedMs: number;
}>;
export type PaperStopContainerProof = Readonly<{
	scenario: "P2.1j";
	node: "v22.23.3";
	platform: "linux";
	arch: "x64";
	steps: readonly [Step<12>, Step<13>];
}>;
export type ContainerProbeEvent = Readonly<{
	type: "PROBE" | "RESULT" | "STOP" | "RECOVER" | "FAIL";
	now: number;
	proof?: unknown;
}>;
export type ContainerProbeState = Readonly<{
	status: "idle" | "running" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "RESERVED"
		| "MATCH"
		| "INVALID_PROOF"
		| "DIVERGENT"
		| "EXPIRED"
		| "INVALID_TIME"
		| "INVALID_SEQUENCE"
		| "STOP"
		| "LOST"
		| "FAIL";
	startedAt: number | null;
	lastAt: number | null;
	proof: PaperStopContainerProof | null;
}>;
