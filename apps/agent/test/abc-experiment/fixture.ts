import type { Candle } from "@dodash/domain";
import { ABC_EXPERIMENT, continuousBatch } from "@dodash/models";
import { abcConfig } from "../../../../packages/backtest/scripts/abc-book.js";
import { rollingIndicators } from "../../../../packages/backtest/scripts/parity-indicators.js";
import type { ExperimentReference } from "./steps.js";

const { startAt, intervalMs, count, warmup, products } = ABC_EXPERIMENT;
const perDay = count / 7;
const ticks = {
	"BTC-USD": 8,
	"ETH-USD": 0.25,
	"SOL-USD": 1 / 64,
	"XRP-USD": 1 / 4096,
};

// Generated directly on January's grid. A noisy trend, breakout, passive fill,
// reversal, then a quiet return to the base. BTC stays neutral. After the first
// close, shorts break one candle before the long so midnight has both kinds of carry.
function candle(id: keyof typeof ticks, cursor: number): Candle {
	const tick = ticks[id];
	const direction = id === "BTC-USD" ? 0 : id === "SOL-USD" ? 1 : -1;
	function phase(n: number) {
		if (n <= 3) return n;
		const lead = direction < 0 ? 2 : 1;
		return ((n + lead + warmup) % perDay) - warmup;
	}
	function price(n: number) {
		const i = phase(n);
		const change =
			i < 0
				? (warmup + i) * 3 + (i % 2 === 0 ? -10 : 10)
				: i === 0
					? 625
					: i === 1
						? 605
						: Math.max(0, 450 - (i - 2) * 6);
		return (10000 + direction * change) * tick;
	}
	const i = phase(cursor);
	const close = price(cursor),
		open = price(cursor - 1),
		spread = tick * (i === 1 ? 35 : 5);
	return {
		start: startAt + cursor * intervalMs,
		open,
		high: Math.max(open, close) + spread,
		low: Math.min(open, close) - spread,
		close,
		volume: i === 0 ? 320 : 100 + (((warmup + i) * 7) % 13),
	};
}
function validate(cursor: number) {
	if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= count)
		throw Error("INVALID_GRID");
}
export function experimentBatch(cursor: number) {
	validate(cursor);
	const length = cursor === 0 ? warmup + 1 : 2;
	return continuousBatch(
		products.map((productId) => ({
			productId,
			candles: Array.from({ length }, (_, i) =>
				candle(productId, cursor - length + 1 + i),
			),
		})),
	);
}
export function experimentReplies(cursor: number) {
	return experimentBatch(cursor).series.map(({ productId, candles }) =>
		candles.map(({ start, open, high, low, close, volume }) => ({
			t: start,
			T: start + intervalMs - 1,
			s: productId.slice(0, -4),
			i: "5m",
			o: String(open),
			h: String(high),
			l: String(low),
			c: String(close),
			v: String(volume),
			n: 1,
		})),
	);
}

/** Four offline SWI passes. Only the current causal slice is handed to the step. */
export async function createExperimentReference(
	length = count,
): Promise<ExperimentReference> {
	validate(length - 1);
	const byProduct = Object.fromEntries(
		products.map((id) => {
			const rows = Array.from({ length: warmup + length }, (_, i) =>
				candle(id, i - warmup),
			);
			return [id, rollingIndicators(rows, abcConfig.indicators)];
		}),
	);
	return (batch, { control: { cursor } }) => {
		if (
			cursor >= length ||
			batch.fingerprint !== experimentBatch(cursor).fingerprint
		)
			throw Error("INVALID_GRID");
		const end = warmup + cursor + 1;
		return Object.fromEntries(
			products.map((id) => {
				const values = byProduct[id]!;
				return [
					id,
					cursor === 0
						? [
								...Array(warmup - 1).fill(null),
								...values.slice(warmup - 1, end),
							]
						: values.slice(end - 1, end),
				];
			}),
		);
	};
}
