import type { PaperAbcArm } from "./paper-abc-parallel.types.js";

export type PaperAbcMonitorEvidence = {
	source: "SYNTHETIC";
	runId: string;
	version: string;
	simulationId: number;
	cursor: number;
	lastClose: number | null;
	revisions: Readonly<Record<PaperAbcArm, number>>;
	state: "waiting" | "halted" | "failed" | "ended";
};
export type PaperAbcMonitorStatus =
	| "healthy"
	| "waiting"
	| "warning"
	| "critical"
	| "halted"
	| "failed"
	| "ended";
export type PaperAbcMonitorCode =
	| "HEALTHY"
	| "WAITING"
	| "LATE"
	| "LAG_LIMIT"
	| "UNSYNCHRONIZED"
	| "HALTED"
	| "INVALID_EVIDENCE"
	| "ENDED";
export type PaperAbcMonitorIncident = {
	key: string;
	code: PaperAbcMonitorCode;
	openedAt: number;
};
export type PaperAbcMonitorHistoryEntry = {
	type:
		| "OPENED"
		| "ESCALATED"
		| "REPLACED"
		| "RESOLVED"
		| "RESET"
		| "RESTARTED";
	simulationId: number;
	at: number;
	code: PaperAbcMonitorCode;
	key: string | null;
	previousKey?: string;
};
export type PaperAbcMonitorContext = {
	evidence: PaperAbcMonitorEvidence;
	cursor: number;
	simulationId: number;
	now: number;
	status: PaperAbcMonitorStatus;
	code: PaperAbcMonitorCode;
	severity: "info" | "warning" | "critical";
	comparable: boolean;
	lastClose: number | null;
	nextClose: number | null;
	delayMs: number;
	incident: PaperAbcMonitorIncident | null;
	history: readonly PaperAbcMonitorHistoryEntry[];
};
export type PaperAbcMonitorEvent =
	| { type: "LOAD_DEMO"; evidence?: PaperAbcMonitorEvidence; now?: number }
	| { type: "SIMULATE_DELAY" }
	| { type: "SIMULATE_MISSED_WAKE" }
	| { type: "SIMULATE_DESYNC" }
	| { type: "SIMULATE_STOP" }
	| { type: "RESTORE_SYNC" }
	| { type: "RESET_DEMO" }
	| { type: "RESTART_DEMO" };
