import { ABC_PROTOCOL, continuousBatch } from "@dodash/models";
import { syntheticCandles } from "../test/abc-lab/indicators-fixture.ts";

const { intervalMs, products, warmup } = ABC_PROTOCOL;
// Ten quiet bars before the synthetic trend put its breakout at step 11.
// The final passive fill cannot occur if the runner restarts flat at step 12.
export function shadowBookFixture() {
	const entry = syntheticCandles(0),
		fill = syntheticCandles(1);
	const series = products.map((productId) => {
		const { start, open } = entry[productId][0];
		const prefix = Array.from({ length: 10 }, (_, i) => ({
			start: start + (i - 10) * intervalMs,
			open,
			high: open,
			low: open,
			close: open,
			volume: 100,
		}));
		return {
			productId,
			candles: [...prefix, ...entry[productId], ...fill[productId]],
		};
	});
	return Array.from({ length: 12 }, (_, i) =>
		continuousBatch(
			series.map(({ productId, candles }) => ({
				productId,
				candles: candles.slice(i, i + warmup + 1),
			})),
		),
	);
}
