import { type Candle, TIMEFRAME_MILLISECONDS } from "@dodash/domain";
import { products, syntheticCandles } from "../abc-lab/indicators-fixture.ts";

const warmup = 200;
const prefix = [0, 1, 2].map(syntheticCandles);
const paths = {
	"BTC-USD": { tick: 8, turns: [37, 53, 88, 108], drift: [4, -5, 7, -6, 5] },
	"ETH-USD": { tick: 0.25, turns: [24, 65, 114], drift: [6, -4, 5, -6] },
	"SOL-USD": { tick: 1 / 64, turns: [44, 82, 130], drift: [5, -6, 4, -5] },
	"XRP-USD": { tick: 1 / 4096, turns: [31, 74, 104], drift: [-4, 6, -5, 5] },
};

type Product = keyof typeof paths;
type Grid = Record<string, readonly Candle[]>;

// All prices are in binary ticks. Sum drift and periodic pullbacks over
// fixed phases, not an expanding replay from the beginning of the fixture.
function candle(product: Product, rank: number, index: number): Candle {
	if (index <= 0) return prefix[0]![product]![index + warmup]!;
	if (index <= 2) return prefix[index]![product]![0]!;
	const anchor = prefix[2]![product]![0]!;
	const { tick, turns, drift } = paths[product];
	const cycles = (i: number) => Math.floor((i + rank * 9) / (17 + rank));
	const noise = (i: number) => (i * 13 + rank * 3) % 7;
	function price(i: number) {
		if (i === 2) return anchor.close;
		let center = anchor.close / tick;
		let first = 3;
		for (const [phase, step] of drift.entries()) {
			const last = Math.min(i, (turns[phase] ?? Infinity) - 1);
			center +=
				step * (last - first + 1 - 9 * (cycles(last) - cycles(first - 1)));
			if (last === i) break;
			first = last + 1;
		}
		return (center + ((i + rank) % 2 === 0 ? 1 : -1) * (10 + noise(i))) * tick;
	}
	const open = price(index - 1);
	const close = price(index);
	const spread = (3 + (noise(index) % 3)) * tick;
	return {
		start: anchor.start + (index - 2) * TIMEFRAME_MILLISECONDS.FIVE_MINUTE,
		open,
		high: Math.max(open, close) + spread,
		low: Math.min(open, close) - spread,
		close,
		volume: 100 + ((index * 17 + rank * 23) % 53),
	};
}

function slice(index: number, length: number): Grid {
	if (
		!Number.isInteger(index) ||
		index < (length === warmup ? -1 : 0) ||
		index >= 144
	)
		throw Error("INVALID_BATCH");
	return Object.fromEntries(
		products.map((product, rank) => [
			product,
			Array.from({ length }, (_, j) =>
				Object.freeze(candle(product, rank, index - length + 1 + j)),
			),
		]),
	);
}

/** Zero-based economic input; only the first batch carries warmup. */
export const enduranceCandles = (index: number) =>
	slice(index, index === 0 ? warmup + 1 : 1);
/** Inclusive 200-candle window. -1 is the snapshot immediately before batch 0. */
export const enduranceWindow = (index: number) => slice(index, warmup);
