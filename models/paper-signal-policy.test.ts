import { describe, expect, it } from "vitest";
import {
	computePaperRiskBasedAllocationBounds,
	evaluatePaperOpenPositionExit,
	evaluatePaperPassiveLimitFill,
	filterPaperEntrySignals,
	resolveEffectivePaperProtectionOptions,
	resolveEffectivePaperProtectionRisk,
	resolvePaperPassiveBook,
	selectPaperLeaderIndicators,
	type PaperPolicyCandle,
	type PaperPolicyIndicators,
	type PaperPolicySignal,
} from "./paper-signal-policy.js";
import type { PaperPositionProtection } from "./paper-position-protection.js";
import type { CycleOutcome } from "./trading-cycle.types.js";

const FIVE_MIN = 300_000;
const ONE_MIN = 60_000;

const makeSignal = (
	overrides: Partial<PaperPolicySignal> = {},
): PaperPolicySignal => ({
	strategyId: "breakout",
	productId: "ETH-USD",
	side: "BUY",
	confidence: 0.8,
	suggestedSize: 1,
	reasonCode: "BREAKOUT_UP",
	...overrides,
});

const makeIndicators = (
	overrides: Partial<PaperPolicyIndicators> = {},
): PaperPolicyIndicators => ({
	emaFast: 102,
	emaSlow: 100,
	rsi: 55,
	trendStrength: 28,
	atr: 0.5,
	plusDi: 30,
	minusDi: 15,
	...overrides,
});

const makeLongProtection = (
	overrides: Partial<PaperPositionProtection> = {},
): PaperPositionProtection => ({
	side: "LONG",
	averagePrice: 100,
	enteredAt: 1_000_000,
	extremePrice: 100.5,
	stopLossPrice: 99,
	takeProfitPrice: 101.05,
	...overrides,
});

const makeShortProtection = (
	overrides: Partial<PaperPositionProtection> = {},
): PaperPositionProtection => ({
	side: "SHORT",
	averagePrice: 100,
	enteredAt: 1_000_000,
	extremePrice: 99.5,
	stopLossPrice: 101,
	takeProfitPrice: 98.95,
	...overrides,
});

describe("models/paper-signal-policy", () => {
	describe("selectPaperLeaderIndicators", () => {
		const previousIndicators = {
			...makeIndicators(),
			snapshotId: "btc-1",
			candleClosedAt: 1_500_000,
		};
		const runtime = (outcome: CycleOutcome = "NO_ACTION") => {
			const lastCycle = { cycleId: "cycle-1", triggeredAt: 1_805_000, outcome };
			const context = {
				...lastCycle,
				indicatorsId: previousIndicators.snapshotId,
				lastDecisionCandleClosedAt: previousIndicators.candleClosedAt + FIVE_MIN,
			};
			return { previousIndicators, lastCycle, machine: { value: "waiting", context } };
		};

		it.each(["NO_ACTION", "ORDER_CONFIRMED", "ORDER_REJECTED", "RISK_REJECTED"] as const)(
			"accepts an admitted BTC snapshot after %s",
			(outcome) => {
				const selected = selectPaperLeaderIndicators(runtime(outcome), FIVE_MIN);
				expect(selected).toEqual(previousIndicators);
				expect(Object.isFrozen(selected)).toBe(true);
				expect(Object.isFrozen(previousIndicators)).toBe(false);
			},
		);

		it.each(["IDLE", "RUNNING", "CANCELLED", "FAILED"] as const)(
			"ignores stale indicators even if the machine returns to waiting after %s",
			(outcome) => {
				expect(selectPaperLeaderIndicators(runtime(outcome), FIVE_MIN)).toBeNull();
			},
		);

		it.each([
			{ cycleId: "other-cycle" },
			{ triggeredAt: 1_806_000 },
			{ indicatorsId: "other-snapshot" },
			{ indicatorsId: null },
			{ lastDecisionCandleClosedAt: null },
		])("rejects a mismatch with the admitted decision %j", (change) => {
			const leader = runtime();
			const context = { ...leader.machine.context, ...change };
			const machine = { ...leader.machine, context };
			expect(selectPaperLeaderIndicators({ ...leader, machine }, FIVE_MIN)).toBeNull();
		});

		it("rejects a restored close after the BTC trigger even if both cycle records agree", () => {
			const leader = runtime();
			const triggeredAt = leader.machine.context.lastDecisionCandleClosedAt - 1;
			const lastCycle = { ...leader.lastCycle, triggeredAt };
			const context = { ...leader.machine.context, triggeredAt };
			const machine = { ...leader.machine, context };
			expect(selectPaperLeaderIndicators({ ...leader, lastCycle, machine }, FIVE_MIN)).toBeNull();
		});

		it("requires both a leader and the timeframe used to admit its candle", () => {
			expect(selectPaperLeaderIndicators(undefined, FIVE_MIN)).toBeNull();
			expect(selectPaperLeaderIndicators(runtime(), ONE_MIN)).toBeNull();
		});
	});

	describe("resolveEffectivePaperProtectionRisk (INV-PSP3)", () => {
		it("caps takeProfitBps at 105 and atrTakeProfitMultiple at 2.5 on 5m", () => {
			const risk = {
				stopLossBps: 50,
				takeProfitBps: 180,
				atrStopLossMultiple: 1.8,
				atrTakeProfitMultiple: 3.5,
			};
			const resolved = resolveEffectivePaperProtectionRisk(FIVE_MIN, risk);
			expect(resolved.takeProfitBps).toBe(105);
			expect(resolved.atrTakeProfitMultiple).toBe(2.5);
			expect(resolved.stopLossBps).toBe(50);
			expect(resolved.atrStopLossMultiple).toBe(1.8);
		});

		it("leaves 1m and 15m risk untouched", () => {
			const risk = {
				stopLossBps: 50,
				takeProfitBps: 180,
				atrStopLossMultiple: 1.8,
				atrTakeProfitMultiple: 3.5,
			};
			expect(resolveEffectivePaperProtectionRisk(ONE_MIN, risk)).toBe(risk);
			expect(resolveEffectivePaperProtectionRisk(900_000, risk)).toBe(risk);
		});
	});

	describe("resolvePaperPassiveBook", () => {
		it("preserves a real fetched order book over synthetic fallback", () => {
			const fetched = { bestBid: 99.9, bestAsk: 100.1, spreadBps: 20 };
			expect(
				resolvePaperPassiveBook({
					fetchedBook: fetched,
					executionMode: "paper",
					executionStyle: "LIMIT_PASSIVE",
					lastClose: 100,
					syntheticHalfSpreadBps: 5,
				}),
			).toBe(fetched);
		});

		it("synthesizes a configurable spread book in paper LIMIT_PASSIVE mode", () => {
			const zeroSpread = resolvePaperPassiveBook({
				fetchedBook: null,
				executionMode: "paper",
				executionStyle: "LIMIT_PASSIVE",
				lastClose: 100,
			});
			expect(zeroSpread).toEqual({ bestBid: 100, bestAsk: 100, spreadBps: 0 });

			const spread = resolvePaperPassiveBook({
				fetchedBook: null,
				executionMode: "paper",
				executionStyle: "LIMIT_PASSIVE",
				lastClose: 100,
				syntheticHalfSpreadBps: 5,
			});
			expect(spread?.bestBid).toBeCloseTo(99.95);
			expect(spread?.bestAsk).toBeCloseTo(100.05);
			expect(spread?.spreadBps).toBe(10);
		});
	});

	describe("evaluatePaperOpenPositionExit (INV-PSP1 & INV-PSP2)", () => {
		it("triggers LONG stop-loss on post-entry wick even if close bounces above stop", () => {
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 2,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000, // closes at 1_300_000 > enteredAt
					open: 100,
					high: 100.4,
					low: 98.8, // hits SL 99
					close: 99.7, // bounced above SL
				},
				protection: makeLongProtection(),
				signals: [],
			});
			expect(decision).toEqual({
				kind: "EXIT",
				side: "SELL",
				quantity: 2,
				reasonCode: "PAPER_STOP_LOSS",
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			});
		});

		it("triggers SHORT stop-loss on post-entry wick even if close drops below stop", () => {
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: -2,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 101.2, // hits SL 101
					low: 99.6,
					close: 100.3, // bounced below SL
				},
				protection: makeShortProtection(),
				signals: [],
			});
			expect(decision).toEqual({
				kind: "EXIT",
				side: "BUY",
				quantity: 2,
				reasonCode: "PAPER_STOP_LOSS",
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			});
		});

		it("prioritizes SL over TP when both wicks hit on the same post-entry candle (worst-case first)", () => {
			const longBoth = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 102, // hits TP 101.05
					low: 98.5, // hits SL 99
					close: 101.5, // even closes above TP!
				},
				protection: makeLongProtection(),
				signals: [],
			});
			expect(longBoth.kind).toBe("EXIT");
			if (longBoth.kind === "EXIT") {
				expect(longBoth.reasonCode).toBe("PAPER_STOP_LOSS");
				expect(longBoth.forceMarketExecution).toBe(true);
				expect(longBoth.wickTakeProfitPrice).toBeNull();
			}

			const shortBoth = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: -1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 101.5, // hits SL 101
					low: 98.0, // hits TP 98.95
					close: 98.5,
				},
				protection: makeShortProtection(),
				signals: [],
			});
			expect(shortBoth.kind).toBe("EXIT");
			if (shortBoth.kind === "EXIT") {
				expect(shortBoth.reasonCode).toBe("PAPER_STOP_LOSS");
				expect(shortBoth.forceMarketExecution).toBe(true);
			}
		});

		it("ignores wick SL and wick TP on the entry candle itself (INV-PSP2)", () => {
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_300_000, // entered after candle closed at 1_300_000
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 102,
					low: 98,
					close: 100.1,
				},
				protection: makeLongProtection({ enteredAt: 1_300_000 }),
				signals: [],
			});
			expect(decision.kind).toBe("FILTER_SIGNALS");
		});

		it("triggers wick TP with wickTakeProfitPrice when SL is not touched", () => {
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 101.2, // hits TP 101.05
					low: 99.8, // stays above SL 99
					close: 100.6,
				},
				protection: makeLongProtection(),
				signals: [],
			});
			expect(decision).toEqual({
				kind: "EXIT",
				side: "SELL",
				quantity: 1,
				reasonCode: "PAPER_TAKE_PROFIT",
				forceMarketExecution: false,
				wickTakeProfitPrice: 101.05,
			});
		});

		it("does not trigger a same-bar wick stop from a stop tightened by that same bar's high (uses wickStopLossPrice)", () => {
			// Prior stop at open was 99.0; current candle rallied to 100.9 (tightening protection.stopLossPrice to 100.4)
			// while dipping only to 99.6 (> 99.0, < 100.4) and closing at 100.7.
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100.1,
					high: 100.9,
					low: 99.6,
					close: 100.7,
				},
				protection: makeLongProtection({
					extremePrice: 100.9,
					stopLossPrice: 100.4,
				}),
				wickStopLossPrice: 99.0,
				signals: [],
			});
			expect(decision.kind).toBe("FILTER_SIGNALS");
		});

		it.each([
			{ offset: -FIVE_MIN, low: 99.8, reason: null },
			{ offset: FIVE_MIN, low: 99.8, reason: null },
			{ offset: -FIVE_MIN, low: 98, reason: "PAPER_STOP_LOSS" },
			{ offset: 0, low: 99.8, reason: "PAPER_LEADER_REVERSAL" },
		])("checks the BTC candle before an altcoin exit (offset $offset, low $low)", ({ offset, low, reason }) => {
			const decision = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle: {
					start: 1_000_000,
					open: 100,
					high: 100.3,
					low,
					close: 100.1,
				},
				protection: makeLongProtection(),
				leaderIndicators: {
					...makeIndicators({ emaFast: 99, emaSlow: 100, rsi: 40, plusDi: 12, minusDi: 28 }),
					candleClosedAt: 1_000_000 + offset,
				},
				signals: [],
			});
			if (reason === null) {
				expect(decision).toEqual({ kind: "FILTER_SIGNALS", signals: [] });
				return;
			}
			expect(decision).toEqual({
				kind: "EXIT",
				side: "SELL",
				quantity: 1,
				reasonCode: reason,
				forceMarketExecution: reason === "PAPER_STOP_LOSS",
				wickTakeProfitPrice: null,
			});
		});
	});

	describe("filterPaperEntrySignals", () => {
		const risingCandles = (count: number, startPrice = 100, step = 0.05): PaperPolicyCandle[] =>
			Array.from({ length: count }, (_, idx) => {
				const close = startPrice + idx * step;
				return {
					start: 1_000_000 + idx * FIVE_MIN,
					open: close - step * 0.5,
					high: close + 0.02,
					low: close - 0.1,
					close,
				};
			});

		it("only applies the BTC entry filter on the same candle", () => {
			const candles = risingCandles(65, 100, 0.02);
			const start = candles.at(-1)!.start;
			const entries = (candleClosedAt: number) => filterPaperEntrySignals({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				triggeredAt: start + FIVE_MIN + 8_500,
				lastTradeAt: null,
				riskCooldownMs: 0,
				candles,
				indicators: makeIndicators({ emaFast: 101.2, emaSlow: 101, rsi: 58 }),
				previousIndicators: makeIndicators(),
				leaderIndicators: {
					...makeIndicators({ emaFast: 99, emaSlow: 100, rsi: 38 }),
					candleClosedAt,
				},
				signals: [makeSignal({ strategyId: "ema-cross" })],
			});
			expect(entries(start)).toHaveLength(0);
			expect(entries(start - FIVE_MIN)).toHaveLength(1);
			expect(entries(start + FIVE_MIN)).toHaveLength(1);
		});

		it("blocks all entries during post-close cooldown", () => {
			const result = filterPaperEntrySignals({
				productId: "ETH-USD",
				timeframeMs: FIVE_MIN,
				triggeredAt: 1_000_000 + FIVE_MIN * 2,
				lastTradeAt: 1_000_000,
				riskCooldownMs: 60_000,
				candles: risingCandles(65),
				indicators: makeIndicators(),
				previousIndicators: makeIndicators(),
				signals: [makeSignal()],
			});
			expect(result).toEqual([]);
		});

		it("blocks low-ADX stretched momentum entries (> 60 bps from EMA60) and allows near-EMA breakouts", () => {
			const candles = risingCandles(65, 100, 0.02);
			// Last candle jumps far above EMA60 (~101 -> 103 = ~200 bps)
			const stretchedCandles = [
				...candles.slice(0, -1),
				{
					start: candles[64]!.start,
					open: 102.5,
					high: 103.2,
					low: 102.4,
					close: 103.1,
				},
			];
			const blocked = filterPaperEntrySignals({
				productId: "BTC-USD",
				timeframeMs: FIVE_MIN,
				triggeredAt: 9_000_000,
				lastTradeAt: null,
				riskCooldownMs: 0,
				candles: stretchedCandles,
				indicators: makeIndicators({
					emaFast: 102.8,
					emaSlow: 102.5,
					rsi: 60,
					trendStrength: 26, // < 32
					atr: 0.5,
				}),
				previousIndicators: makeIndicators(),
				signals: [makeSignal({ productId: "BTC-USD", strategyId: "ema-cross" })],
			});
			expect(blocked).toEqual([]);

			const allowed = filterPaperEntrySignals({
				productId: "BTC-USD",
				timeframeMs: FIVE_MIN,
				triggeredAt: 9_000_000,
				lastTradeAt: null,
				riskCooldownMs: 0,
				candles,
				indicators: makeIndicators({
					emaFast: 101.2,
					emaSlow: 101.0,
					rsi: 58,
					trendStrength: 26,
					atr: 0.5,
				}),
				previousIndicators: makeIndicators(),
				signals: [makeSignal({ productId: "BTC-USD", strategyId: "ema-cross" })],
			});
			expect(allowed).toHaveLength(1);
			expect(allowed[0]?.sizeMultiplier).toBe(1.15);
		});
	});

	describe("computePaperRiskBasedAllocationBounds (INV-PSP6)", () => {
		it("segregates 2x short notional from freeCollateral and caps flat openings at ~6 bps equity risk", () => {
			const shortBounds = computePaperRiskBasedAllocationBounds({
				allowPaperShort: true,
				cash: 12_000,
				positionQuantity: -50,
				lastClose: 100,
				maxDecisionNotional: 5_000,
				risk: { stopLossBps: 50 },
			});
			expect(shortBounds.freeCollateral).toBe(2_000);
			expect(shortBounds.effectiveMaxDecisionNotional).toBe(5_000);

			const flatBounds = computePaperRiskBasedAllocationBounds({
				allowPaperShort: true,
				cash: 10_000,
				positionQuantity: 0,
				lastClose: 100,
				maxDecisionNotional: 5_000,
				risk: { stopLossBps: 50 }, // 0.005 -> riskBudget = $6 -> max notional = $1200
			});
			expect(flatBounds.freeCollateral).toBe(10_000);
			expect(flatBounds.effectiveMaxDecisionNotional).toBeCloseTo(1_200);
		});

		it("INV-PSP14 : applique le budget de risque en long-only ssi riskBudgetSizing est activé", () => {
			const legacySpot = computePaperRiskBasedAllocationBounds({
				allowPaperShort: false,
				cash: 10_000,
				positionQuantity: 0,
				lastClose: 100,
				maxDecisionNotional: 5_000,
				risk: { stopLossBps: 50 },
			});
			expect(legacySpot.freeCollateral).toBe(10_000);
			expect(legacySpot.effectiveMaxDecisionNotional).toBe(5_000);

			const cappedSpot = computePaperRiskBasedAllocationBounds({
				allowPaperShort: false,
				riskBudgetSizing: true,
				cash: 10_000,
				positionQuantity: 0,
				lastClose: 100,
				maxDecisionNotional: 5_000,
				risk: { stopLossBps: 50 },
			});
			expect(cappedSpot.freeCollateral).toBe(10_000);
			expect(cappedSpot.effectiveMaxDecisionNotional).toBeCloseTo(1_200);

			const customRatioSpot = computePaperRiskBasedAllocationBounds({
				allowPaperShort: false,
				riskBudgetSizing: true,
				cash: 10_000,
				positionQuantity: 0,
				lastClose: 100,
				maxDecisionNotional: 5_000,
				risk: { stopLossBps: 50 },
				policy: { riskBudgetEquityRatio: 0.0015 }, // $15 / 0.005 = $3,000
			});
			expect(customRatioSpot.effectiveMaxDecisionNotional).toBeCloseTo(3_000);
		});
	});

	describe("evaluatePaperPassiveLimitFill (INV-PSP8 & INV-PSP9)", () => {
		const candle = { open: 100, high: 100.5, low: 99.5, close: 100.2 };

		it("always admits MARKET orders", () => {
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "MARKET",
					side: "BUY",
					limitPrice: null,
					executionCandle: candle,
				}),
			).toEqual({ filled: true, fillPrice: null });
		});

		it("rejects LIMIT orders with missing or non-positive limitPrice", () => {
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "BUY",
					limitPrice: null,
					executionCandle: candle,
				}),
			).toEqual({ filled: false, reason: "INVALID_LIMIT_PRICE" });
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "SELL",
					limitPrice: 0,
					executionCandle: candle,
				}),
			).toEqual({ filled: false, reason: "INVALID_LIMIT_PRICE" });
		});

		it("fills LIMIT BUY iff executionCandle.low <= limitPrice", () => {
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "BUY",
					limitPrice: 99.5,
					executionCandle: candle,
				}),
			).toEqual({ filled: true, fillPrice: 99.5 });
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "BUY",
					limitPrice: 99.49,
					executionCandle: candle,
				}),
			).toEqual({ filled: false, reason: "LIMIT_NOT_CROSSED" });
		});

		it("fills LIMIT SELL iff executionCandle.high >= limitPrice", () => {
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "SELL",
					limitPrice: 100.5,
					executionCandle: candle,
				}),
			).toEqual({ filled: true, fillPrice: 100.5 });
			expect(
				evaluatePaperPassiveLimitFill({
					orderType: "LIMIT",
					side: "SELL",
					limitPrice: 100.51,
					executionCandle: candle,
				}),
			).toEqual({ filled: false, reason: "LIMIT_NOT_CROSSED" });
		});
	});

	describe("mode ATR-adaptatif (INV-PSP10..INV-PSP13)", () => {
		const hourMs = 3_600_000;

		it("propage atrAdaptiveTrailing uniquement lorsque atrAdaptiveMode est actif", () => {
			expect(resolveEffectivePaperProtectionOptions(undefined, undefined)).toBeUndefined();
			expect(
				resolveEffectivePaperProtectionOptions({ atrAdaptiveMode: false }, undefined),
			).toBeUndefined();
			expect(
				resolveEffectivePaperProtectionOptions({ atrAdaptiveMode: true }, undefined),
			).toEqual({ atrAdaptiveTrailing: true });
			expect(
				resolveEffectivePaperProtectionOptions(
					{ atrAdaptiveMode: true },
					{ atrAdaptiveTrailing: false },
				),
			).toEqual({ atrAdaptiveTrailing: false });
		});

		it("débloque boxStretch à 180 bps sous ATR=100 bps et normalise la confiance breakout/ema-cross dans [0.6, 1.0]", () => {
			const t0 = 1_700_000_000_000;
			const candles: PaperPolicyCandle[] = [];
			for (let i = 0; i < 65; i += 1) {
				const base = 100 + i * 0.04;
				candles.push({
					start: t0 + i * hourMs,
					open: base - 0.1,
					high: base + 0.2,
					low: base - 0.2,
					close: base,
				});
			}
			// Dernière bougie : cassure franche à +1.8 % (~180 bps au-dessus de EMA60), ADX = 24 (< 32), ATR = 1.0 (~100 bps)
			const prevHigh = Math.max(...candles.slice(-20).map((c) => c.high));
			const close = prevHigh + 0.4;
			candles.push({
				start: t0 + 65 * hourMs,
				open: prevHigh - 0.1,
				high: close + 0.05,
				low: prevHigh - 0.15,
				close,
			});

			const indicators = makeIndicators({
				emaFast: close - 0.3,
				emaSlow: close - 1.0,
				rsi: 60,
				trendStrength: 24,
				atr: 1.0,
				plusDi: 28,
				minusDi: 14,
			});
			const signals = [
				makeSignal({ strategyId: "breakout", side: "BUY", confidence: 0.12 }),
				makeSignal({ strategyId: "ema-cross", side: "BUY", confidence: 0.09 }),
				makeSignal({ strategyId: "rsi-reversion", side: "BUY", confidence: 0.45 }),
			];

			// En mode par défaut (boxStretchMaxBps = 60), breakout et ema-cross sont bloqués
			const legacy = filterPaperEntrySignals({
				productId: "ETH-USD",
				timeframeMs: hourMs,
				triggeredAt: t0 + 66 * hourMs,
				lastTradeAt: null,
				riskCooldownMs: 300_000,
				candles,
				indicators,
				previousIndicators: indicators,
				signals,
			});
			expect(legacy.map((s) => s.signal.strategyId)).toEqual(["rsi-reversion"]);
			expect(legacy[0]?.confidenceOverride).toBeUndefined();

			// En mode atrAdaptiveMode (3.2 * ~100 bps = ~320 bps), les 3 signaux passent
			const adaptive = filterPaperEntrySignals({
				productId: "ETH-USD",
				timeframeMs: hourMs,
				triggeredAt: t0 + 66 * hourMs,
				lastTradeAt: null,
				riskCooldownMs: 300_000,
				candles,
				indicators,
				previousIndicators: indicators,
				signals,
				policy: { atrAdaptiveMode: true },
			});
			expect(adaptive.map((s) => s.signal.strategyId)).toEqual([
				"breakout",
				"ema-cross",
				"rsi-reversion",
			]);
			expect(adaptive[0]!.confidenceOverride).toBeGreaterThanOrEqual(0.6);
			expect(adaptive[0]!.confidenceOverride).toBeLessThanOrEqual(1.0);
			expect(adaptive[1]!.confidenceOverride).toBeGreaterThanOrEqual(0.6);
			expect(adaptive[1]!.confidenceOverride).toBeLessThanOrEqual(1.0);
			expect(adaptive[2]!.confidenceOverride).toBeUndefined();
		});

		it("filtre une sortie stratégie inverse à +80 bps sous ATR=100 bps (seuil 1.3x ATR = 130 bps)", () => {
			const protection: PaperPositionProtection = {
				side: "LONG",
				averagePrice: 100,
				enteredAt: 1_000_000,
				extremePrice: 100.9,
				stopLossPrice: 98.2,
				takeProfitPrice: 103.5,
			};
			const sellReversal = [makeSignal({ side: "SELL", strategyId: "ema-cross" })];
			const lastCandle = {
				start: 1_000_000 + hourMs,
				open: 100.5,
				high: 100.9,
				low: 100.3,
				close: 100.8, // +80 bps
			};
			const indicators = makeIndicators({ rsi: 58, atr: 1.0 });

			const legacyExit = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: hourMs,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle,
				protection,
				indicators,
				signals: sellReversal,
			});
			expect(legacyExit).toEqual({
				kind: "FILTER_SIGNALS",
				signals: sellReversal, // +80 bps > 45 bps => laisse sortir en legacy
			});

			const adaptiveExit = evaluatePaperOpenPositionExit({
				productId: "ETH-USD",
				timeframeMs: hourMs,
				positionQuantity: 1,
				averagePrice: 100,
				enteredAt: 1_000_000,
				lastCandle,
				protection,
				indicators,
				signals: sellReversal,
				policy: { atrAdaptiveMode: true },
			});
			expect(adaptiveExit).toEqual({
				kind: "FILTER_SIGNALS",
				signals: [], // +80 bps <= 130 bps => filtre la sortie prématurée
			});
		});
	});
});
