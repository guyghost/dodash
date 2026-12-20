import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import type { ContinuousBatch, ContinuousSnapshot } from "@dodash/models";
import type { PaperAbcBook } from "../../../../packages/backtest/scripts/abc-book.js";
import { abcConfig } from "../../../../packages/backtest/scripts/parity-config.js";

const { warmup, indicators: config } = abcConfig;

/** Called once per validated close. The overlap has already been checked by the
 * coordinator. Restore one bounded market window from A (shared by all arms),
 * never any financial field, and never bootstrap Tau from reference snapshots. */
export async function enduranceIndicators(
	batch: ContinuousBatch,
	previous: Pick<ContinuousSnapshot, "control" | "books">,
) {
	const initial = previous.control.cursor === 0;
	const history = initial ? null : (previous.books.A as PaperAbcBook).candles;
	const closedBatch: Record<string, readonly Candle[]> = {};
	const indicators: Record<string, (IndicatorSnapshot | null)[]> = {};
	for (const { productId, candles } of batch.series) {
		const latest = initial ? candles : candles.slice(1);
		closedBatch[productId] = latest;
		const window = history ? [...history[productId]!, ...latest] : latest;
		if (window.length !== warmup + 1) throw Error("INVALID_WINDOW");
		const series: (IndicatorSnapshot | null)[] = initial
			? Array(warmup - 1).fill(null)
			: [];
		// Await each session before starting another, including the two initial windows.
		for (let offset = initial ? 0 : 1; offset <= 1; offset++) {
			const computed = await computeIndicators(
				window.slice(offset, offset + warmup),
				config,
			);
			if (!computed.ok) throw Error("INDICATOR_FAILED");
			series.push(computed.value);
		}
		indicators[productId] = series;
	}
	return { closedBatch, indicators };
}
