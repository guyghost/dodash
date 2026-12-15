import { describe, expect, it } from "vitest";
import {
	normalizePaperPositionProtection,
	resolvePaperPositionProtection,
	type PaperPositionProtectionInput,
} from "./paper-position-protection.js";

const input = (
	positionQuantity: number,
	high: number,
	low: number,
): PaperPositionProtectionInput => ({
	positionQuantity,
	averagePrice: 100,
	enteredAt: 1_000,
	candles: [{ start: 2_000, high, low, close: (high + low) / 2 }],
	risk: { stopLossBps: 35, takeProfitBps: 500 },
});

describe("durable paper position protection", () => {
	it.each([1, -1])(
		"retains the favorable extreme after a rolling window and restoration for quantity %s",
		(quantity) => {
			const first = resolvePaperPositionProtection(
				null,
				input(quantity, 101, 99),
			);
			expect(first).not.toBeNull();
			const restored = normalizePaperPositionProtection(
				JSON.parse(JSON.stringify(first)),
			);
			const second = resolvePaperPositionProtection(
				restored,
				input(quantity, 100.4, 99.6),
			);
			expect(second?.extremePrice).toBe(quantity > 0 ? 101 : 99);
			expect(second?.stopLossPrice).toBe(first?.stopLossPrice);
		},
	);

	it.each([1, -1])(
		"does not loosen a stop when ATR increases for quantity %s",
		(quantity) => {
			const original = {
				...input(quantity, 101, 99),
				atr: 0.1,
				risk: {
					stopLossBps: 35,
					takeProfitBps: 500,
					atrStopLossMultiple: 2,
					atrTakeProfitMultiple: 3,
				},
			};
			const first = resolvePaperPositionProtection(null, original);
			const second = resolvePaperPositionProtection(first, {
				...original,
				atr: 5,
			});
			expect(second?.stopLossPrice).toBe(first?.stopLossPrice);
		},
	);

	it("clears a flat position and resets extremes on a new entry or direction", () => {
		const first = resolvePaperPositionProtection(null, input(1, 110, 100));
		expect(
			resolvePaperPositionProtection(first, { ...input(0, 100, 100) }),
		).toBeNull();
		const next = resolvePaperPositionProtection(first, {
			...input(1, 100, 100),
			enteredAt: 3_000,
		});
		expect(next?.extremePrice).toBe(100);
		expect(next?.stopLossPrice).toBeCloseTo(99.65);
		expect(
			resolvePaperPositionProtection(first, input(-1, 100, 100))?.side,
		).toBe("SHORT");
	});

	it("rejects absent and malformed persisted plans", () => {
		const valid = resolvePaperPositionProtection(null, input(1, 101, 100));
		expect(normalizePaperPositionProtection(undefined)).toBeNull();
		expect(
			normalizePaperPositionProtection({ ...valid, extremePrice: Number.NaN }),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({ ...valid, enteredAt: -1 }),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({
				...valid,
				side: "SHORT",
				extremePrice: 101,
			}),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({ ...valid, stopLossPrice: 0 }),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({ ...valid, takeProfitPrice: -1 }),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({
				...valid,
				side: "LONG",
				takeProfitPrice: 99,
			}),
		).toBeNull();
		expect(
			normalizePaperPositionProtection({
				...valid,
				side: "SHORT",
				extremePrice: 99,
				takeProfitPrice: 101,
			}),
		).toBeNull();
	});

	it("supports custom trailing and stale-decay options while preserving defaults", () => {
		const FIVE_MIN = 300_000;
		const t0 = 1_700_000_100_000;
		const custom = resolvePaperPositionProtection(null, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			timeframeMs: FIVE_MIN,
			atr: 0.1,
			candles: [{ start: t0 + FIVE_MIN, high: 100.45, low: 100, close: 100.4 }],
			risk: { stopLossBps: 50, takeProfitBps: 150 },
			options: {
				trailActivateBpsMultiMinute: 40,
				trailMinLockBpsTier1MultiMinute: 15,
			},
		});
		expect(custom?.stopLossPrice).toBeGreaterThanOrEqual(100.15);
	});

	it("clamps short takeProfitDistance and long stopDistance to remain strictly positive even for >= 10_000 bps", () => {
		const shortPlan = resolvePaperPositionProtection(null, {
			positionQuantity: -1,
			averagePrice: 100,
			enteredAt: 1_000,
			candles: [{ start: 2_000, high: 100.1, low: 99.9, close: 100 }],
			risk: { stopLossBps: 50, takeProfitBps: 10_000 },
		});
		expect(shortPlan).not.toBeNull();
		expect(shortPlan?.stopLossPrice).toBeCloseTo(100.5);
		expect(shortPlan?.takeProfitPrice).toBeGreaterThan(0);
		expect(shortPlan?.takeProfitPrice).toBeLessThan(100);
	});

	it.each([1, -1])(
		"does not prematurely tighten initial stopLossPrice when ATR decreases before trailing activates (v10 INV-AR11) for quantity %s",
		(quantity) => {
			const entry = {
				...input(quantity, 100.2, 99.8),
				atr: 1.0,
				risk: {
					stopLossBps: 50,
					takeProfitBps: 150,
					atrStopLossMultiple: 1.8,
					atrTakeProfitMultiple: 3.5,
				},
			};
			const first = resolvePaperPositionProtection(null, entry);
			expect(first).not.toBeNull();
			// Initial stop should be ~1.8 away (98.2 for LONG, 101.8 for SHORT), not 0.5
			expect(first?.stopLossPrice).toBeCloseTo(quantity > 0 ? 98.2 : 101.8);
			// Next candle: ATR drops to 0.1, trade is still flat (peakGainBps < 75)
			const second = resolvePaperPositionProtection(first, {
				...entry,
				atr: 0.1,
			});
			expect(second?.stopLossPrice).toBeCloseTo(first!.stopLossPrice);
		},
	);

	it("includes the first post-entry 5m candle whose close is strictly after enteredAt while excluding the entry candle (v10 INV-AR12)", () => {
		const FIVE_MIN = 300_000;
		const entryStart = 1_700_000_100_000;
		const enteredAt = entryStart + FIVE_MIN + 8_500; // staggered trigger 8.5s after candle close
		const firstPostStart = entryStart + FIVE_MIN;
		const result = resolvePaperPositionProtection(null, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt,
			timeframeMs: FIVE_MIN,
			candles: [
				// Entry candle [T0, T0+5m): spike to 105 BEFORE entry must be ignored
				{ start: entryStart, high: 105, low: 99, close: 100 },
				// First post-entry candle [T0+5m, T0+10m): spike to 101.2 AFTER entry must be captured
				{ start: firstPostStart, high: 101.2, low: 99.9, close: 100.5 },
			],
			risk: { stopLossBps: 50, takeProfitBps: 150 },
		});
		expect(result?.extremePrice).toBe(101.2);
	});

	it("applies 2-tier progressive trailing on >= 5m while keeping 1m unchanged (v11 INV-AR14)", () => {
		const FIVE_MIN = 300_000;
		const t0 = 1_700_000_100_000;
		const base = {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			timeframeMs: FIVE_MIN,
			atr: 0.1,
			risk: {
				stopLossBps: 50,
				takeProfitBps: 105,
				atrStopLossMultiple: 1.8,
				atrTakeProfitMultiple: 2.5,
			},
		};
		// Tier 1 (+65 bps >= 60 bps): locks at least +22 bps (100.22), trails by 32 bps (100.65 - 0.322 = 100.328)
		const tier1 = resolvePaperPositionProtection(null, {
			...base,
			candles: [{ start: t0 + FIVE_MIN, high: 100.65, low: 100.1, close: 100.5 }],
		});
		expect(tier1?.stopLossPrice).toBeGreaterThan(100.22);
		expect(tier1?.stopLossPrice).toBeLessThan(100.5);

		// Tier 2 (+95 bps >= 90 bps): tightens trail to 25 bps (100.95 - 0.252 = 100.698 >= +55 bps)
		const tier2 = resolvePaperPositionProtection(tier1, {
			...base,
			candles: [{ start: t0 + 2 * FIVE_MIN, high: 100.95, low: 100.6, close: 100.8 }],
		});
		expect(tier2!.stopLossPrice).toBeGreaterThan(tier1!.stopLossPrice);
		expect(tier2!.stopLossPrice).toBeGreaterThanOrEqual(100.55);
	});

	it.each([1, -1])(
		"tightens stale >= 5m positions monotonically at 16 and 24 bars when peakGainBps < 38 while keeping < 16 bars and 1m unchanged (v12 INV-AR16) for quantity %s",
		(quantity) => {
			const FIVE_MIN = 300_000;
			const t0 = 1_700_000_100_000;
			const makeFlatBars = (count: number) =>
				Array.from({ length: count }, (_, idx) => ({
					start: t0 + idx * FIVE_MIN,
					high: 100.2,
					low: 99.8,
					close: 100,
				}));
			const baseCfg = {
				positionQuantity: quantity,
				averagePrice: 100,
				enteredAt: t0,
				timeframeMs: FIVE_MIN,
				atr: 0.5,
				risk: {
					stopLossBps: 50,
					takeProfitBps: 105,
					atrStopLossMultiple: 2.0, // stopDistance = max(0.50, 1.00) = 1.00
					atrTakeProfitMultiple: 2.5,
				},
			};

			// At 10 bars (< 16): initial stop unchanged (99.0 for LONG, 101.0 for SHORT)
			const p10 = resolvePaperPositionProtection(null, {
				...baseCfg,
				candles: makeFlatBars(10),
			});
			expect(p10?.stopLossPrice).toBeCloseTo(quantity > 0 ? 99.0 : 101.0);

			// At 16 bars (>= 16): tightened to 0.70x stopDistance (99.30 for LONG, 100.70 for SHORT)
			const p16 = resolvePaperPositionProtection(p10, {
				...baseCfg,
				candles: makeFlatBars(16),
			});
			expect(p16?.stopLossPrice).toBeCloseTo(quantity > 0 ? 99.3 : 100.7);

			// At 24 bars (>= 24): tightened to 0.45x stopDistance (99.55 for LONG, 100.45 for SHORT)
			const p24 = resolvePaperPositionProtection(p16, {
				...baseCfg,
				candles: makeFlatBars(24),
			});
			expect(p24?.stopLossPrice).toBeCloseTo(quantity > 0 ? 99.55 : 100.45);

			// Monotonicity: if ATR spikes to 3.0 on bar 25, stop never loosens back
			const p25Spike = resolvePaperPositionProtection(p24, {
				...baseCfg,
				atr: 3.0,
				candles: makeFlatBars(25),
			});
			expect(p25Spike?.stopLossPrice).toBeCloseTo(p24!.stopLossPrice);

			// 1m horizon (< 300_000 ms) remains untouched even at 30 bars
			const p1m = resolvePaperPositionProtection(null, {
				...baseCfg,
				timeframeMs: 60_000,
				candles: Array.from({ length: 30 }, (_, idx) => ({
					start: t0 + idx * 60_000,
					high: 100.2,
					low: 99.8,
					close: 100,
				})),
			});
			expect(p1m?.stopLossPrice).toBeCloseTo(quantity > 0 ? 99.0 : 101.0);
		},
	);

	it("INV-PSP10 & INV-PSP12 : indexe l'activation du trailing sur l'ATR et préserve la monotonie sous spike ATR", () => {
		const t0 = 1_700_000_000_000;
		const hourMs = 3_600_000;
		const risk = {
			stopLossBps: 50,
			takeProfitBps: 150,
			atrStopLossMultiple: 1.8,
			atrTakeProfitMultiple: 3.5,
		};

		// ATR = 1.0 sur prix 100 => 100 bps. À +80 bps (high 100.80), le défaut active le trailing (80 >= 60),
		// tandis que atrAdaptiveTrailing attend 1.8 * 100 = 180 bps.
		const bar80 = [
			{ start: t0 + hourMs, high: 100.8, low: 99.9, close: 100.5 },
		];
		const default80 = resolvePaperPositionProtection(null, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			candles: bar80,
			timeframeMs: hourMs,
			atr: 1.0,
			risk,
		});
		const adaptive80 = resolvePaperPositionProtection(null, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			candles: bar80,
			timeframeMs: hourMs,
			atr: 1.0,
			risk,
			options: { atrAdaptiveTrailing: true },
		});
		expect(default80!.stopLossPrice).toBeGreaterThan(100); // trailing armé en défaut
		expect(adaptive80!.stopLossPrice).toBeCloseTo(98.2); // stop initial 100 - 1.8*1.0 conservé

		// À +200 bps (>= 180 bps), atrAdaptiveTrailing s'active et verrouille un gain positif
		const bar200 = [
			...bar80,
			{ start: t0 + 2 * hourMs, high: 102.0, low: 100.4, close: 101.8 },
		];
		const adaptive200 = resolvePaperPositionProtection(adaptive80, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			candles: bar200,
			timeframeMs: hourMs,
			atr: 1.0,
			risk,
			options: { atrAdaptiveTrailing: true },
		});
		expect(adaptive200!.stopLossPrice).toBeGreaterThanOrEqual(100.5);

		// Monotonie (INV-PSP12) : si l'ATR double (2.0 => seuil 360 bps > 200 bps) à la barre suivante,
		// le stop déjà relevé ne redescend jamais.
		const barNext = [
			...bar200,
			{ start: t0 + 3 * hourMs, high: 101.9, low: 101.0, close: 101.2 },
		];
		const afterAtrSpike = resolvePaperPositionProtection(adaptive200, {
			positionQuantity: 1,
			averagePrice: 100,
			enteredAt: t0,
			candles: barNext,
			timeframeMs: hourMs,
			atr: 2.0,
			risk,
			options: { atrAdaptiveTrailing: true },
		});
		expect(afterAtrSpike!.stopLossPrice).toBeGreaterThanOrEqual(
			adaptive200!.stopLossPrice,
		);
	});
});
