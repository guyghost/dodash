import type {
	ContinuousBatch,
	ContinuousCode,
	ContinuousCommit,
	ContinuousResult,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import type { ExperimentSnapshot } from "./paper-abc-experiment.js";
export type ExperimentCommand =
	| {
			type:
				| "PREPARE"
				| "RECHECK"
				| "ARM"
				| "SIMULATE"
				| "TICK"
				| "STOP"
				| "RECOVER";
	  }
	| { type: "RESET"; humanReset: boolean; reconciled: boolean };
export type ExperimentInit =
	"INIT_OK" | "INIT_UNKNOWN" | "CONFLICT" | "STOPPED" | "EXPIRED";
export type ExperimentCommit = ContinuousCommit | "LAG_LIMIT" | "INVALID_GRID";
export type ExperimentRead =
	ExperimentSnapshot | "EMPTY" | "CONFLICT" | "UNAVAILABLE" | "STOPPED";
export type ExperimentControl = {
	state:
		| ContinuousResult["state"]
		| "checking"
		| "ready"
		| "blocked"
		| "initializing";
	cursor: number;
};
export type ExperimentResult = ExperimentControl & {
	nextClose: number | null;
	code:
		| ContinuousCode
		| ExperimentInit
		| "READY"
		| "MISSING_EVIDENCE"
		| "INVALID_CONFIG"
		| "NOT_AUTHORIZED"
		| "RECOVERED"
		| "CHECKING"
		| "INITIALIZING"
		| "RECOVERING";
	effect: ContinuousResult["effect"] | "CHECK" | "INIT";
};
export type ExperimentEvent =
	| ExperimentCommand["type"]
	| ExperimentInit
	| ExperimentCommit
	| "CHECKED"
	| "RESTORED"
	| "BATCH_READY"
	| "ALL_STAGED"
	| "SOURCE_UNAVAILABLE"
	| "ARM_FAILED"
	| "TIMEOUT"
	| "STORAGE_UNAVAILABLE";
export interface ExperimentEffects {
	now(): number;
	manifest: unknown;
	localId(): string | null;
	initialize(now: () => number): ExperimentInit;
	read(expected?: ContinuousStages): ExperimentRead;
	stop(state: "failed" | "halted"): void;
	responses(
		cursor: number,
		signal: AbortSignal,
	): readonly unknown[] | Promise<readonly unknown[]>;
	stage(
		previous: ExperimentSnapshot,
		batch: ContinuousBatch,
	): Promise<ContinuousStages>;
	commit(
		previous: ExperimentSnapshot,
		batch: ContinuousBatch,
		stages: ContinuousStages,
		now: () => number,
	): ExperimentCommit;
}
