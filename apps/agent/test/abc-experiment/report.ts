import {
	ABC_EXPERIMENT,
	type ContinuousSeries,
	type ExperimentReport,
	type ExperimentReportStats,
	experimentDailyReport,
	type PaperAbcArm,
	type ParityRow,
} from "@dodash/models";
import { stats } from "../../scripts/breakout-stats.mjs";
import type { ExperimentStorage } from "./storage.js";

const { products, warmup, initialUsdPerProduct, intervalMs, broker } =
	ABC_EXPERIMENT;
const perDay = 86_400_000 / intervalMs;

/** Both daily boundaries come from the same sealed SQLite read snapshot. */
export function readExperimentReport(
	storage: ExperimentStorage,
	day: number,
): ExperimentReport {
	if (
		!Number.isSafeInteger(day) ||
		day < 1 ||
		day * perDay > ABC_EXPERIMENT.count
	)
		return { status: "INVALID" };
	const limit = day * perDay;
	try {
		const history = storage.history(limit);
		if (!history) return { status: "INVALID" };
		const { cursor, batches } = history;
		if (cursor < limit) return experimentDailyReport({ day, cursor });
		if (batches.length !== limit) return { status: "INVALID" };
		const candles: Record<string, ContinuousSeries["candles"][number][]> = {};
		for (const product of products) candles[product] = [];
		const input = {
			warmup,
			initialCapital: initialUsdPerProduct,
			intervalMs,
			broker,
			candles,
		};
		const rows: Record<PaperAbcArm, ParityRow[]> = { A: [], B: [], C: [] };
		let previous: ExperimentReportStats | null = null,
			current: ExperimentReportStats | null = null;
		for (const [i, { batch, rows: next }] of batches.entries()) {
			for (const series of batch.series)
				candles[series.productId]!.push(
					...(i ? series.candles.slice(1) : series.candles),
				);
			for (const arm of ["A", "B", "C"] as const) rows[arm].push(...next[arm]);
			const revision = i + 1;
			if (revision !== limit - perDay && revision !== limit) continue;
			const compute = (arm: PaperAbcArm) => {
				const {
					realized,
					unrealized,
					fees,
					maxDrawdown,
					closed,
					wins,
					open,
					limits,
				} = stats(input, rows[arm], products, true);
				// stats.capital is the initial balance, not the closing marked equity.
				const capital = next[arm].reduce((sum, row) => sum + row.equity, 0);
				return {
					arm,
					revision,
					closeAt: batch.close,
					capital,
					realized,
					unrealized,
					fees,
					maxDrawdown,
					closed,
					wins,
					open,
					pending: limits.pending,
				};
			};
			const prefix = { A: compute("A"), B: compute("B"), C: compute("C") };
			if (revision === limit) current = prefix;
			else previous = prefix;
		}
		return experimentDailyReport({ day, cursor, current, previous });
	} catch {
		return { status: "INVALID" };
	}
}
