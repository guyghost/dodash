import type { ContinuousBatch } from "./paper-abc-continuous.types.js";
import { ABC_HOLDOUT } from "./paper-abc-holdout.js";
import { validateMarketGrid } from "./paper-abc-market-grid.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";
import { BREAKOUT_HOLDOUT } from "./paper-breakout-holdout.js";

const runId = "ABC-EXP-20270123-v1";
const startAt = Date.UTC(2027, 0, 23),
	endAt = Date.UTC(2027, 0, 30);
const { intervalMs, warmup } = ABC_PILOT;
export const ABC_EXPERIMENT_LOCAL_ID = "LOCAL-ABC-EXP-20270123-v1";
export const ABC_EXPERIMENT = Object.freeze({
	...ABC_PILOT,
	runId,
	version: "P1.9d-v1",
	namespace: `paper-abc-experiment/${runId}`,
	books: Object.freeze({
		A: `${runId}:A`,
		B: `${runId}:B`,
		C: `${runId}:C`,
	} as const),
	startAt,
	endAt,
	archiveStart: startAt - warmup * intervalMs,
	firstClose: startAt + intervalMs,
	count: (endAt - startAt) / intervalMs,
} as const);

function exact(value: unknown, expected: unknown): boolean {
	if (value === expected) return true;
	if (
		!value ||
		!expected ||
		typeof value !== "object" ||
		typeof expected !== "object" ||
		Array.isArray(value) !== Array.isArray(expected)
	)
		return false;
	const keys = Reflect.ownKeys(expected);
	return (
		Reflect.ownKeys(value).length === keys.length &&
		keys.every(
			(key) =>
				Object.hasOwn(value, key) &&
				exact(Reflect.get(value, key), Reflect.get(expected, key)),
		)
	);
}
export function validateExperimentBatch(
	batch: ContinuousBatch,
	close: number,
	previous?: ContinuousBatch | null,
): "INVALID_GRID" | "SOURCE_UNAVAILABLE" | "BATCH_READY" {
	if (
		!Number.isSafeInteger(close) ||
		(previous &&
			validateExperimentBatch(previous, close - intervalMs) !== "BATCH_READY")
	)
		return "INVALID_GRID";
	return validateMarketGrid(ABC_EXPERIMENT, batch, close, previous);
}
export function validExperimentManifest(value: unknown): boolean {
	return (
		exact(value, ABC_EXPERIMENT) &&
		[BREAKOUT_HOLDOUT, ABC_HOLDOUT, ABC_PILOT].every(
			(reserved) =>
				ABC_EXPERIMENT.archiveStart >= reserved.endAt ||
				endAt <= reserved.archiveStart,
		)
	);
}
