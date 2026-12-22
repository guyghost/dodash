import { ABC_PROTOCOL, continuousBatch } from "@dodash/models";
import { expect, it, onTestFinished, vi } from "vitest";
import { benchmarkShadowBook } from "./paper-stop-incremental.mjs";
import * as book from "./paper-stop-shadow-book.mjs";
import { shadowBookFixture } from "./paper-stop-shadow-fixture.mjs";

const { products } = ABC_PROTOCOL;
it("V2: real C carries the prior passive limit and returns only four decisions at the twelfth close", async () => {
	const windows = shadowBookFixture();
	const rows = await book.runShadowBook(windows);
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
	const windows = shadowBookFixture();
	for (const invalid of [
		null,
		windows.slice(1),
		[...windows, windows[11]],
		windows.toReversed(),
		windows.with(5, windows[4]),
		windows.with(9, { ...windows[9], fingerprint: "stale" }),
	])
		await expect(book.runShadowBook(invalid)).rejects.toThrow("INVALID_STEP");
});

it("V2: fresh fingerprints cannot hide a revised overlap, changed product or missing warmup candle", async () => {
	const windows = shadowBookFixture();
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
			book.runShadowBook(windows.with(11, continuousBatch(revised))),
		).rejects.toThrow("INVALID_STEP");
	}
});

it("V3: timing is optional and delivered once, only after the twelfth validated step", async () => {
	const engine = await import("../../../packages/backtest/scripts/abc-book.ts");
	const indicators = await import("../test/abc-endurance/indicators.ts");
	const compute = vi
		.spyOn(indicators, "enduranceIndicators")
		.mockImplementation(async (batch) => ({ closeAt: batch.close }));
	const step = vi
		.spyOn(engine, "stepPaperAbcBook")
		.mockImplementation(async ({ arm, previous, closeAt }) => ({
			next: {
				arm,
				revision: (previous?.revision ?? 0) + 1,
				configHash: ABC_PROTOCOL.arms.C.configHash,
				closeAt,
			},
			decisions: products.map((productId) => ({ productId, closeAt })),
		}));
	onTestFinished(() => {
		compute.mockRestore();
		step.mockRestore();
	});
	const windows = shadowBookFixture();
	const timing = vi.fn();
	const rows = await book.runShadowBook(windows, timing);
	expect(timing).toHaveBeenCalledTimes(1);
	const [samples] = timing.mock.calls[0];
	expect(samples.steps).toHaveLength(12);
	expect(samples.validationMs).toBeGreaterThan(0);
	expect(samples.loadingMs).toBeGreaterThan(0);
	for (const sample of samples.steps) {
		expect(sample.indicatorsMs).toBeGreaterThan(0);
		expect(sample.portfolioMs).toBeGreaterThan(0);
	}
	expect(await book.runShadowBook(windows)).toEqual(rows);
	step.mockResolvedValueOnce("INVALID");
	await expect(book.runShadowBook(windows, timing)).rejects.toThrow(
		"INVALID_STEP",
	);
	expect(timing).toHaveBeenCalledTimes(1);
});

// Deterministic phase samples isolate the calculations from machine load. The
// offline caller runs the full benchmark; the V2 test above keeps the real path.
function simulatedRuns() {
	const samples = {
		validationMs: 2,
		loadingMs: 3,
		steps: [100, 11, 4, 10, 2, 6, 9, 7, 3, 5, 1, 8].map((indicatorsMs) => ({
			indicatorsMs,
			portfolioMs: 0.25,
		})),
	};
	const rows = products.map((productId) => ({
		productId,
		signals: [{ confidence: 1 }],
	}));
	const reference = structuredClone(rows);
	const runner = vi
		.spyOn(book, "runShadowBook")
		.mockImplementation(async (_windows, onTiming) => {
			if (!onTiming) return reference;
			onTiming(samples);
			return rows;
		});
	onTestFinished(() => runner.mockRestore());
	return { samples, rows, reference, runner };
}

it("V3: reports all phases and excludes bootstrap from the eleven increment statistics", async () => {
	const { samples, rows, runner } = simulatedRuns();
	const result = await benchmarkShadowBook();
	expect(runner).toHaveBeenCalledTimes(2);
	expect(runner.mock.calls[0][0]).toEqual(runner.mock.calls[1][0]);
	expect(result.rows).toEqual(rows);
	expect(result.timing).toEqual({
		validationMs: 2,
		loadingMs: 3,
		bootstrapMs: 100.25,
		medianIncrementMs: 6.25,
		maxIncrementMs: 11.25,
		totalMs: 174,
		exactParity: true,
		steps: samples.steps.map((sample, i) => ({
			...sample,
			revision: i + 1,
			totalMs: sample.indicatorsMs + sample.portfolioMs,
		})),
	});
});

it("V3: rejects an unrounded difference in one of the final four decisions", async () => {
	const { reference } = simulatedRuns();
	reference[3].signals[0].confidence -= Number.EPSILON;
	await expect(benchmarkShadowBook()).rejects.toThrow("PARITY_MISMATCH");
});

it("V3: rejects partial timing or any zero, negative or non-finite phase", async () => {
	const { samples } = simulatedRuns();
	for (const [obj, key, bad] of [
		[samples, "validationMs", 0],
		[samples, "loadingMs", Infinity],
		[samples.steps[0], "indicatorsMs", NaN],
		[samples.steps[11], "portfolioMs", -1],
	]) {
		const good = obj[key];
		obj[key] = bad;
		await expect(benchmarkShadowBook()).rejects.toThrow("INVALID_TIMING");
		obj[key] = good;
	}
	samples.steps.pop();
	await expect(benchmarkShadowBook()).rejects.toThrow("INVALID_TIMING");
});
