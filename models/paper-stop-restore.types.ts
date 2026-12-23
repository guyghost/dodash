import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";
export type PaperStopRestoreProof = Readonly<{
	scenario: "P2.1k";
	node: "v22.23.3";
	platform: "linux";
	arch: "x64";
	bootId: string;
	revision: 12 | 13;
	steps: 12 | 1;
	parent: string | null;
	snapshotHash: string;
	snapshotBytes: number;
	positions: Readonly<Record<string, Position | null>>;
	fingerprint: string;
	elapsedMs: number;
}>;
export type PaperStopRestoreEvent = Readonly<{
	type:
		| "RESERVE_12"
		| "SAVE_12"
		| "STOPPED_12"
		| "RESERVE_13"
		| "SAVE_13"
		| "STOPPED_13"
		| "RECOVER"
		| "STOP"
		| "FAIL";
	now: number;
	proof?: unknown;
}>;
export type PaperStopRestoreState = Readonly<{
	status:
		| "idle"
		| "computing12"
		| "saved"
		| "offline"
		| "computing13"
		| "restored"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "RESERVED_12"
		| "SAVED"
		| "OFFLINE"
		| "RESERVED_13"
		| "RESTORED"
		| "MATCH"
		| "INVALID_SEQUENCE"
		| "INVALID_PROOF"
		| "INVALID_TIME"
		| "EXPIRED"
		| "LOST"
		| "STOP"
		| "FAIL";
	lastAt: number | null;
	startedAt: number | null;
	revision: 0 | 12 | 13;
	first: PaperStopRestoreProof | null;
	second: PaperStopRestoreProof | null;
}>;
