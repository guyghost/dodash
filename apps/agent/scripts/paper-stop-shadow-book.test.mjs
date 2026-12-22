import { ABC_PROTOCOL, continuousBatch } from "@dodash/models";
import { expect, it } from "vitest";
import { syntheticCandles } from "../test/abc-lab/indicators-fixture.ts";
import { runShadowBook } from "./paper-stop-shadow-book.mjs";

const { intervalMs, products, warmup } = ABC_PROTOCOL;
// Ten quiet bars before the synthetic trend put its breakout at step 11.
// The final passive fill cannot occur if the runner restarts flat at step 12.
function fixture() {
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

it("V2: real C carries the prior passive limit and returns only four decisions at the twelfth close", async () => {
	const windows = fixture();
	const rows = await runShadowBook(windows);
	expect(rows.map((row) => row.productId)).toEqual(products);
	expect(rows.every((row) => row.closeAt === windows[11].close)).toBe(true);
	const [btc, eth, sol, xrp] = rows;
	expect(sol.positionQuantity).toBeGreaterThan(0);
	expect(sol.protection).toMatchObject({ side: "LONG" });
	expect(sol.settlements).toMatchObject([
		{ parentClose: windows[10].close, outcome: "FILLED" },
	]);
	for (const flat of [btc, eth, xrp])
		expect(flat).toMatchObject({
			positionQuantity: 0,
			protection: null,
			settlements: [],
		});
}, 90000);

it("V2: rejects truncated, duplicated, misordered or stale windows", async () => {
	const windows = fixture();
	for (const invalid of [
		null,
		windows.slice(1),
		[...windows, windows[11]],
		windows.toReversed(),
		windows.with(5, windows[4]),
		windows.with(9, { ...windows[9], fingerprint: "stale" }),
	])
		await expect(runShadowBook(invalid)).rejects.toThrow("INVALID_STEP");
});

it("V2: fresh fingerprints cannot hide a revised overlap, changed product or missing warmup candle", async () => {
	const windows = fixture();
	for (const change of [
		(series) => {
			series[3].candles[50].volume++;
		},
		(series) => {
			series[1].productId = "BTC-USD";
		},
		(series) => {
			series[2].candles.shift();
		},
		(series) => {
			series[1].candles.at(-1).low = -1;
		},
	]) {
		const revised = structuredClone(windows[11].series);
		change(revised);
		await expect(
			runShadowBook(windows.with(11, continuousBatch(revised))),
		).rejects.toThrow("INVALID_STEP");
	}
});
