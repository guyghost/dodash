import type { ContinuousControl } from "./paper-abc-continuous.types.js";
import type { PaperAbcArm } from "./paper-abc-parallel.types.js";

export type WatchRun = {
	runId: string;
	version: string;
	mode: string;
	approved: boolean;
	private: boolean;
};

export type WatchEvidence =
	| null
	| "UNAVAILABLE"
	| {
			runId: string;
			version: string;
			control: ContinuousControl;
			revisions: Record<PaperAbcArm, number>;
			lastClose: number | null;
	  };

export type WatchState =
	| "idle"
	| "waiting"
	| "healthy"
	| "warning"
	| "critical"
	| "halted"
	| "failed"
	| "ended";
export type WatchEffect =
	"NONE" | "INCIDENT_OPENED" | "ESCALATED" | "REPLACED" | "RESOLVED";
export type WatchIncidentCode =
	| "LATE"
	| "LAG_LIMIT"
	| "UNAVAILABLE"
	| "UNSYNCHRONIZED"
	| "STOPPED"
	| "ENGINE_FAILED"
	| "INVALID_EVIDENCE";
export type WatchCode =
	| WatchIncidentCode
	| "DISABLED"
	| "INVALID_CONFIG"
	| "WAITING"
	| "ON_TIME"
	| "COMPLETE"
	| "WRITE_FAILED";

export type WatchIncident = {
	id: string;
	family: Exclude<WatchIncidentCode, "LATE" | "LAG_LIMIT"> | "DELAY";
	code: WatchIncidentCode;
	openedAt: number;
	cursor: number;
};

export type WatchSnapshot = {
	state: WatchState;
	code: WatchCode;
	incident: WatchIncident | null;
	effect: WatchEffect;
	now: number;
	cursor: number;
	sequence: number;
};
