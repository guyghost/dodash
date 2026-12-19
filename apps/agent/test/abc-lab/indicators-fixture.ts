import { type Candle, TIMEFRAME_MILLISECONDS } from "@dodash/domain";

// Injected starts, never the Worker clock. Prices use binary tick sizes so that
// the exact OHLCV bytes (part of the snapshot ID) are portable across engines.
const first = Date.UTC(2027, 1, 2);
const ticks = {
	"BTC-USD": 8,
	"ETH-USD": 0.25,
	"SOL-USD": 1 / 64,
	"XRP-USD": 1 / 4096,
};
export const products = Object.keys(ticks) as (keyof typeof ticks)[];

function candle(product: keyof typeof ticks, i: number): Candle {
	const tick = ticks[product];
	// Keep BTC neutral so its leader signal does not mask either direction.
	const direction = product === "BTC-USD" ? 0 : product === "SOL-USD" ? 1 : -1;
	// A noisy drift, then opposite high-volume breakouts, a retracement to
	// settle passive orders and a reversal through protective levels.
	function price(n: number) {
		const change =
			n < 200 ? n * 3 + (n % 2 === 0 ? -10 : 10) : [625, 605, 450][n - 200]!;
		return (10000 + direction * change) * tick;
	}
	const open = price(i - 1);
	const close = price(i);
	const spread = (i === 201 ? 35 : 5) * tick;
	return {
		start: first + (i - 200) * TIMEFRAME_MILLISECONDS.FIVE_MINUTE,
		open,
		high: Math.max(open, close) + spread,
		low: Math.min(open, close) - spread,
		close,
		volume: i === 200 ? 320 : 100 + ((i * 7) % 13),
	};
}

export function syntheticCandles(
	index: number,
): Record<string, readonly Candle[]> {
	if (!Number.isInteger(index) || index < 0 || index > 2)
		throw new Error("INVALID_BATCH");
	return Object.fromEntries(
		products.map((product) => [
			product,
			index === 0
				? Array.from({ length: 201 }, (_, i) => candle(product, i))
				: [candle(product, 200 + index)],
		]),
	);
}
