import type {
	ContinuousBatch,
	ContinuousSeries,
} from "./paper-abc-continuous.types.js";
import { ABC_PROTOCOL } from "./paper-abc-holdout.js";

const { intervalMs, warmup } = ABC_PROTOCOL;
type Candle = ContinuousSeries["candles"][number];
const values = ({ start, open, high, low, close, volume }: Candle) => [
	start,
	open,
	high,
	low,
	close,
	volume,
];
// Clé canonique sans perte comme P1.7a, réservée à la comparaison interne.
export function continuousBatch(
	series: readonly ContinuousSeries[],
): ContinuousBatch {
	const close = (series[0]?.candles.at(-1)?.start ?? NaN) + intervalMs;
	const fingerprint = JSON.stringify(
		series.map((s) => [s.productId, s.candles.map(values)]),
	);
	return { close, series, fingerprint };
}
export function validCandle(c: Candle, start: number) {
	return (
		!!c &&
		Object.keys(c).length === 6 &&
		c.start === start &&
		values(c).every(Number.isFinite) &&
		c.low > 0 &&
		c.volume >= 0 &&
		c.low <= Math.min(c.open, c.close) &&
		c.high >= Math.max(c.open, c.close)
	);
}
export function validateMarketGrid(
	{
		firstClose,
		endAt,
		products,
	}: { firstClose: number; endAt: number; products: readonly string[] },
	batch: ContinuousBatch,
	close: number,
	last?: ContinuousBatch | null,
) {
	if (
		close < firstClose ||
		close > endAt ||
		close % intervalMs !== 0 ||
		(last && last.close !== close - intervalMs)
	)
		return "INVALID_GRID";
	const length = close === firstClose ? warmup + 1 : 2;
	const from = close - length * intervalMs;
	let missing = false;
	if (!batch || !Array.isArray(batch.series) || batch.series.length !== 4)
		return "INVALID_GRID";
	for (const [i, product] of products.entries()) {
		const row = batch.series[i];
		if (
			row?.productId !== product ||
			Object.keys(row).length !== 2 ||
			!Array.isArray(row.candles)
		)
			return "INVALID_GRID";
		const candles = row.candles;
		if (candles.length === length - 1) missing = true;
		else if (candles.length !== length) return "INVALID_GRID";
		for (let n = 0; n < candles.length; n++)
			if (!validCandle(candles[n], from + n * intervalMs))
				return "INVALID_GRID";
		if (
			last &&
			JSON.stringify(values(last.series[i]!.candles.at(-1)!)) !==
				JSON.stringify(values(candles[0]))
		)
			return "INVALID_GRID";
	}
	if (batch.fingerprint !== continuousBatch(batch.series).fingerprint)
		return "INVALID_GRID";
	if (missing) return "SOURCE_UNAVAILABLE";
	return batch.close === close && Object.keys(batch).length === 3
		? "BATCH_READY"
		: "INVALID_GRID";
}
