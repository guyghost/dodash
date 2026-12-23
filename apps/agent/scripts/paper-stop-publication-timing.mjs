import { isDeepStrictEqual as same } from "node:util";
import { STOP_DAY } from "@dodash/models";
import { dayBatches } from "./paper-stop-day-engine.mjs";
import { applyDayInputs } from "./paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

const protectedBook = (step) =>
	step?.decisions.some((row) => row.positionQuantity !== 0);
export async function measureStopPublication(
	steps,
	load = loadShadowEngine,
	clock = () => performance.now(),
) {
	if (steps.length !== STOP_DAY.count) throw Error("INVALID_STEPS");
	const { enduranceIndicators, stepPaperAbcBook } = await load();
	const batches = dayBatches(),
		measurements = [];
	let prior = null;
	for (const [cursor, expected] of steps.entries()) {
		if (!protectedBook(expected) && !protectedBook(steps[cursor - 1])) {
			prior = null;
			continue;
		}
		// Only the first incremental calculation of a contiguous block restores a checkpoint.
		const previous = prior ?? structuredClone(steps[cursor - 1]?.book ?? null);
		const start = clock();
		const inputs = await enduranceIndicators(batches[cursor], {
			control: { cursor },
			books: { A: { candles: previous?.candles } },
		});
		const computed = clock();
		const actual = await applyDayInputs(
			stepPaperAbcBook,
			previous,
			batches[cursor],
			inputs,
		);
		const settled = clock();
		if (!same(actual, expected)) throw Error("PARITY_MISMATCH");
		const confirmed = clock();
		const phases = [computed - start, settled - computed, confirmed - settled];
		if (phases.some((n) => !Number.isFinite(n) || n <= 0))
			throw Error("INVALID_TIMING");
		const [indicatorsMs, portfolioMs, parityMs] = phases;
		measurements.push({
			revision: cursor + 1,
			indicatorsMs,
			portfolioMs,
			parityMs,
		});
		prior = actual.book;
	}
	return measurements;
}
