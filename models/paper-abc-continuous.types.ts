import type { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type {
	PaperAbcArm,
	PaperAbcProduct,
} from "./paper-abc-parallel.types.js";

export type ContinuousControl = {
	state: "idle" | "waiting" | "failed" | "halted" | "ended";
	cursor: number; // Nombre de lots validés, révision commune des trois livres.
	stopped: boolean;
};
export type ContinuousSeries = {
	productId: PaperAbcProduct;
	candles: readonly {
		start: number;
		open: number;
		high: number;
		low: number;
		close: number;
		volume: number;
	}[];
};
export type ContinuousBatch = {
	close: number;
	fingerprint: string;
	series: readonly ContinuousSeries[];
};
export type ContinuousStage = {
	arm: PaperAbcArm;
	runId: string;
	configHash: string;
	close: number;
	fingerprint: string;
	previousRevision: number;
	revision: number;
	next: unknown;
	decisions: readonly { productId: PaperAbcProduct; decision: unknown }[];
	operations: readonly { product: string; id: string; payload?: unknown }[];
};
export type ContinuousStages = Record<PaperAbcArm, ContinuousStage>;
export type ContinuousSnapshot = {
	control: ContinuousControl;
	manifest: typeof ABC_CONTINUOUS;
	books: Record<PaperAbcArm, unknown>;
	last: ContinuousBatch | null;
};
export type ContinuousCommit =
	"COMMIT_OK" | "COMMIT_UNKNOWN" | "CONFLICT" | "DUPLICATE" | "STOPPED";
export type ContinuousCode =
	| ContinuousCommit
	| "DISABLED"
	| "BUSY"
	| "WAIT"
	| "FETCH_DUE"
	| "SOURCE_UNAVAILABLE"
	| "LAG_LIMIT"
	| "INVALID_GRID"
	| "BATCH_READY"
	| "ALL_STAGED"
	| "ARM_FAILED"
	| "TIMEOUT"
	| "STORAGE_UNAVAILABLE"
	| "PREFLIGHT_FAILED"
	| "RESET"
	| "ENDED"
	| "FAILED"
	| "HALTED";
export type ContinuousResult = {
	state:
		| ContinuousControl["state"]
		| "recovering"
		| "fetching"
		| "applying"
		| "committing";
	code: ContinuousCode;
	nextClose: number | null;
	effect: "NONE" | "FETCH" | "STAGE" | "COMMIT" | "READ" | "STOP";
};
export type ContinuousEvent =
	| ContinuousCommit
	| "TICK"
	| "STOP"
	| "RESET"
	| "ARM"
	| "SOURCE_UNAVAILABLE"
	| "BATCH_READY"
	| "ARM_FAILED"
	| "TIMEOUT"
	| "ALL_STAGED";
export interface ContinuousStorage {
	// Vérifier les preuves persistées, y compris les trois résultats si le commit incertain est présent.
	read(expected?: ContinuousStages): ContinuousSnapshot | "CONFLICT" | "BUSY";
	commit(
		previous: ContinuousSnapshot,
		batch: ContinuousBatch,
		staged: ContinuousStages,
	): ContinuousCommit;
	stop(state: "failed" | "halted", code: ContinuousCode): void;
}
type MaybePromise<T> = T | Promise<T>;
export interface ContinuousEffects extends ContinuousStorage {
	now(): number;
	fetch(
		close: number,
		previous: ContinuousSnapshot,
		signal: AbortSignal,
	): Promise<ContinuousBatch | "SOURCE_UNAVAILABLE">;
	indicators?(
		batch: ContinuousBatch,
		previous: ContinuousSnapshot,
	): MaybePromise<unknown>;
	stage(
		arm: PaperAbcArm,
		book: unknown,
		batch: ContinuousBatch,
		indicators: unknown,
		cursor: number,
	): MaybePromise<ContinuousStage>;
}
