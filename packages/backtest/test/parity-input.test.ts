import { readFileSync } from "node:fs";
import { type Candle, createProductId } from "@dodash/domain";
import {
	DEFAULT_INDICATOR_CONFIG,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import { describe, expect, it, vi } from "vitest";
import { rollingIndicators } from "../scripts/parity-indicators.js";
import {
	loadParityInput,
	parseParityArchive,
	validateParityDataset,
} from "../scripts/parity-input.js";

// Le calcul Prolog est vérifié à part ; ici, isoler l'alignement et la préparation des entrées.
vi.mock("../scripts/parity-indicators.js", () => ({
	rollingIndicators: vi.fn((series: readonly Candle[]) =>
		series.map(({ start, close }, i): IndicatorSnapshot | null =>
			i < 199
				? null
				: {
						snapshotId: `test-${start}`,
						candleClosedAt: start,
						rsi: 50,
						emaFast: close,
						emaSlow: close,
						macd: 0,
						atr: 1,
						historicalVolatility: 1,
						momentum: 0,
						periodicReturns: { 1: 0, 5: 0, 20: 0 },
						ohlcvVwap: close,
						tradeVwap: null,
						orderBookVwap: null,
						bidAskSpread: null,
						relativeVolume: 1,
						volumeSpike: false,
						volumeTrend: 0,
						vwapDeviation: 0,
						trendStrength: 1,
					},
		),
	),
}));
const dir = new URL(
	"../../../docs/analysis/evidence-paper-optimization-2026-12-15/",
	import.meta.url,
);
const bytes = readFileSync(new URL("candles-5m.json", dir));
const manifest = JSON.parse(
	readFileSync(new URL("datasets-manifest.json", dir), "utf8"),
);
const dataset = JSON.parse(new TextDecoder().decode(bytes));
const btc = dataset.products["BTC-USD"] as readonly Candle[];

describe("P0.5 V1 / PA1", () => {
	it("épingle les octets et la fenêtre, même si le manifeste a été modifié", () => {
		expect(() =>
			parseParityArchive(manifest, Buffer.concat([bytes, Buffer.from(" ")])),
		).toThrow("INPUT");
		const invalid = structuredClone(manifest);
		invalid.timeframes.FIVE_MINUTE.sha256 = "0".repeat(64);
		expect(() => parseParityArchive(invalid, bytes)).toThrow("INPUT");
		expect(() =>
			validateParityDataset({ ...dataset, endAt: dataset.endAt + 300_000 }),
		).toThrow("INPUT");
		expect(() =>
			validateParityDataset({
				...dataset,
				products: { ...dataset.products, X: [] },
			}),
		).toThrow("INPUT");
	});

	it.each([
		["trou", { start: btc[1]!.start + 300_000 }],
		["doublon", { start: btc[0]!.start }],
		["OHLC incohérent", { low: btc[1]!.high + 1 }],
		["volume négatif", { volume: -1 }],
		["prix non fini", { close: Number.NaN }],
	] as const)("refuse %s indépendamment de l'empreinte", (_, mutation) => {
		const altered = [...btc];
		altered[1] = { ...altered[1]!, ...mutation };
		expect(() =>
			validateParityDataset({
				...dataset,
				products: { ...dataset.products, "BTC-USD": altered },
			}),
		).toThrow("INPUT");
	});

	it("rejette un leader horodaté dans le futur avant de le mettre en cache", async () => {
		const aligned = rollingIndicators(btc, DEFAULT_INDICATOR_CONFIG);
		vi.mocked(rollingIndicators).mockReturnValueOnce(
			aligned.map(
				(snapshot) =>
					snapshot && {
						...snapshot,
						candleClosedAt: snapshot.candleClosedAt + 300_000,
					},
			),
		);
		vi.resetModules();
		const isolated = await import("../scripts/parity-input.js");
		await expect(isolated.loadParityInput("PRODUCT")).rejects.toThrow("INPUT");
	});

	it("fournit 19 196 clés, leader au même créneau, configuration A0_5M_LIVE et aucun ordre pendant l’échauffement", async () => {
		const run = await loadParityInput("PRODUCT");
		expect(run.products).toEqual(["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"]);
		expect(run).toMatchObject({
			datasetHash:
				"f6cf5d65d563e21c216b51777fd36173b0bfc10ad8b2ddda7af23286f34e18cc",
			initialCapital: 10_000,
			warmup: 200,
			intervalMs: 300_000,
			maxDecisionNotional: 2_500,
			minNetQuantity: 1e-6,
			portfolioRisk: { maxGrossExposure: 20_000, maxDailyLoss: 1_000 },
			broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
			policy: {
				enabled: true,
				allowShort: true,
				riskBudgetSizing: true,
				executionStyle: "LIMIT_PASSIVE",
				passiveExecution: "NEXT_PRIMARY_CLOSE",
				candleLimit: 200,
			},
			indicators: { rsiMode: "WILDER", adxWarmupMultiplier: 2 },
		});
		const keys = new Set<string>();
		for (const p of run.products) {
			const series = run.candles[p]!;
			expect(series).toHaveLength(4999);
			for (const c of series.slice(run.warmup)) {
				keys.add(`${p}:${c.start + run.intervalMs}`);
				if (run.leaderIndicatorsByStart[c.start]?.candleClosedAt !== c.start)
					throw new Error("INPUT");
			}
		}
		expect(keys.size).toBe(19_196);
		const snapshots = run.snapshots["BTC-USD"]!;
		expect(run.leaderIndicatorsByStart[btc[200]!.start]).toBe(snapshots[200]);
		expect(snapshots[198]).toBeNull();
		const product = createProductId("BTC-USD");
		if (!product.ok) throw new Error("INPUT");
		const signals = run.strategies.evaluateAll({
			productId: product.value,
			candles: btc.slice(0, 200),
			indicators: snapshots[199]!,
			previousIndicators: null,
		});
		expect(run.strategies.ids).toEqual([
			"breakout",
			"ema-cross",
			"rsi-reversion",
		]);
		expect(signals.ok && signals.value.map((s) => s.side)).toEqual([
			"HOLD",
			"HOLD",
			"HOLD",
		]);
		const portfolio = await loadParityInput("PORTFOLIO");
		expect(portfolio.snapshots).toBe(run.snapshots);
		expect(portfolio.configHash).not.toBe(run.configHash);
		expect((await loadParityInput("PRODUCT")).configHash).toBe(run.configHash);
	});
});
