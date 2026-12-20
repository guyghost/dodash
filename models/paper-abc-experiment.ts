import { validateBookStages, validBook } from "./paper-abc-book-validation.js";
import type {
	ContinuousBatch,
	ContinuousSnapshot,
	ContinuousStages,
} from "./paper-abc-continuous.types.js";
import {
	ABC_EXPERIMENT as grid,
	ABC_EXPERIMENT_LOCAL_ID as local,
	validateExperimentBatch,
} from "./paper-abc-experiment.calendar.js";
export type ExperimentSnapshot = Omit<ContinuousSnapshot, "manifest"> & {
	runId: string;
};
const { count, firstClose, intervalMs } = grid;
export const EXPERIMENT_PUBLICATION_DELAY_MS = 60_000;
export function experimentClose(cursor: number) {
	return Number.isSafeInteger(cursor) && cursor >= 0 && cursor < count
		? firstClose + cursor * intervalMs
		: null;
}
export function experimentFreshness(cursor: number, now: number) {
	const close = experimentClose(cursor);
	if (
		close === null ||
		!Number.isSafeInteger(now) ||
		now < 0 ||
		now > 8640000000000000 ||
		(cursor > 0 && now < close - intervalMs)
	)
		return "INVALID_GRID";
	return now >= close + 900000
		? "LAG_LIMIT"
		: now < close + EXPERIMENT_PUBLICATION_DELAY_MS
			? "WAIT"
			: "FETCH_DUE";
}
export function validateExperimentStages(
	stages: ContinuousStages,
	batch: ContinuousBatch,
	cursor: number,
) {
	if (batch.close !== experimentClose(cursor)) return "CONFLICT";
	return validateBookStages(local, grid.products, stages, batch, cursor);
}
export function validExperimentSnapshot(s: ExperimentSnapshot) {
	if (s?.runId !== local || !s.control || !s.books) return false;
	const { state, cursor, stopped } = s.control;
	return (
		["waiting", "failed", "halted", "ended"].includes(state) &&
		stopped === (state === "failed" || state === "halted") &&
		(state === "ended") === (cursor === count) &&
		Number.isSafeInteger(cursor) &&
		cursor >= 0 &&
		cursor <= count &&
		Object.keys(s.books).length === 3 &&
		(["A", "B", "C"] as const).every((a) => validBook(s.books[a], a, cursor)) &&
		(cursor === 0
			? s.last === null
			: !!s.last &&
				validateExperimentBatch(s.last, grid.startAt + cursor * intervalMs) ===
					"BATCH_READY")
	);
}
