import {
	createCandle,
	createProductId,
	createSignal,
	ok,
	type Candle,
	type Signal,
} from "@dodash/domain";
import type { StrategyRegistry } from "@dodash/strategies";
import { describe, expect, it } from "vitest";
import { evaluateV2 } from "../src/evaluation-v2.js";
import { replayBacktest, type BacktestConfig } from "../src/replay.js";

const FIVE_MIN = 300_000;
const productId = (() => {
	const id = createProductId("ETH-USD");
	if (!id.ok) throw new Error("invalid productId");
	return id.value;
})();

const makeCandle = (
	index: number,
	open: number,
	high: number,
	low: number,
	close: number,
): Candle => {
	const candle = createCandle({
		start: 1_700_000_000_000 + index * FIVE_MIN,
		open,
		high,
		low,
		close,
		volume: 100,
	});
	if (!candle.ok) throw new Error(`invalid candle ${index}`);
	return candle.value;
};

const makeRegistry = (
	evaluate: (candles: readonly Candle[]) => readonly Signal[],
): StrategyRegistry => ({
	ids: ["ema-cross"],
	get: () => undefined,
	evaluateAll: (input) => ok(evaluate(input.candles)),
});

const baseConfig = (
	strategies: StrategyRegistry,
	overrides: Partial<BacktestConfig> = {},
): BacktestConfig => ({
	runId: "paper-policy-parity",
	agentId: "agent-paper-1",
	productId,
	intervalMs: FIVE_MIN,
	initialCapital: 10_000,
	maxDecisionNotional: 5_000,
	minNetQuantity: 0.0001,
	indicators: {
		emaFastPeriod: 3,
		emaSlowPeriod: 6,
		rsiPeriod: 6,
		atrPeriod: 6,
		historicalVolatilityPeriod: 6,
		momentumPeriod: 3,
		returnPeriods: [1],
		vwapPeriod: 6,
		relativeVolumePeriod: 3,
		volumeSpikeThreshold: 2,
		volumeTrendPeriod: 6,
		trendStrengthPeriod: 6,
	},
	strategies,
	risk: {
		maxOrderNotional: 5_000,
		maxPositionNotional: 5_000,
		maxGrossExposure: 5_000,
		maxDailyLoss: 2_000,
		cooldownMs: 0,
		stopLossBps: 50,
		takeProfitBps: 180,
	},
	broker: {
		feeBps: 6,
		slippageBps: 2,
		makerFeeBps: 2,
	},
	...overrides,
});

describe("packages/backtest paper-signal-policy parity (INV-PSP5)", () => {
	const longEntryScenario = () => {
		// Oscillating uptrend so RSI stays ~55-62 (below 66 climax) and ADX >= 22,
		// then candle 20 triggers BUY, fills at candle 21 open, candle 22 wicks below 50bps SL and bounces.
		const candles: Candle[] = [];
		let price = 100;
		for (let i = 0; i < 20; i += 1) {
			const delta = i % 3 === 2 ? -0.15 : 0.25;
			const open = price;
			const close = price + delta;
			candles.push(
				makeCandle(
					i,
					open,
					Math.max(open, close) + 0.08,
					Math.min(open, close) - 0.08,
					close,
				),
			);
			price = close;
		}
		// Candle 20: mild pullback / consolidation keeps RSI < 66 while emaFast > emaSlow
		const c20Open = price;
		const c20Close = price - 0.05;
		candles.push(makeCandle(20, c20Open, c20Open + 0.05, c20Close - 0.05, c20Close));
		// Candle 21: order fills at open = c20Close (~102.2); SL is 50 bps below (~101.69)
		const entryOpen = c20Close;
		candles.push(
			makeCandle(21, entryOpen, entryOpen + 0.15, entryOpen - 0.1, entryOpen + 0.08),
		);
		// Candle 22: post-entry wick drops 1.0% below entryOpen (hits SL!) AND bounces to close above entryOpen
		candles.push(
			makeCandle(
				22,
				entryOpen + 0.05,
				entryOpen + 0.1,
				entryOpen * 0.99,
				entryOpen + 0.05,
			),
		);
		// Candle 23: SL exit fills at open
		candles.push(
			makeCandle(23, entryOpen, entryOpen + 0.1, entryOpen - 0.1, entryOpen),
		);

		const registry = makeRegistry((prefix) => {
			if (prefix.length === 21) {
				const buy = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "BUY",
					confidence: 1,
					suggestedSize: 50, // wants ~$5,100 notional, should be capped by 6 bps risk budget (~$1,200)
					reasonCode: "EMA_CROSS_UP",
				});
				return buy.ok ? [buy.value] : [];
			}
			return [];
		});

		const config = baseConfig(registry, {
			paperSignalPolicy: {
				enabled: true,
				allowShort: true,
				executionStyle: "LIMIT_PASSIVE",
				policy: {
					climaxRsiHighMultiMinute: 85,
					climaxAtrMultMultiMinute: 4,
				},
			},
		});
		return { candles, config };
	};

	it.each([
		{ dated: false, trades: 0 },
		{ dated: true, trades: 2 },
	])("uses the BTC map key only for undated snapshots (dated=$dated)", async ({ dated, trades }) => {
		const { candles, config } = longEntryScenario();
		const start = candles[20]!.start;
		const result = await replayBacktest(candles, {
			...config,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				leaderIndicatorsByStart: {
					[start]: {
						emaFast: 99, emaSlow: 100, rsi: 38, trendStrength: 35,
						...(dated ? { candleClosedAt: start - FIVE_MIN } : {}),
					},
				},
			},
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.value.trades).toHaveLength(trades);
	}, 15_000);

	it("caps flat opening notional at ~6 bps equity risk and exits on symmetric post-entry wick SL", async () => {
		const { candles, config } = longEntryScenario();
		const result = await replayBacktest(candles, config);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value).not.toHaveProperty("passiveExecution");
		expect(result.value.trades[0]!.fill.executedAt).toBe(candles[21]!.start);

		// Trade 1: BUY entry capped by 6 bps risk sizing (~$1,200 notional, well below $5,000 maxDecisionNotional)
		expect(result.value.trades.length).toBe(2);
		const entry = result.value.trades[0]!;
		const exit = result.value.trades[1]!;
		const entryNotional = entry.fill.price * entry.fill.quantity;
		expect(entryNotional).toBeLessThan(1_500);
		expect(entryNotional).toBeGreaterThan(500);

		// Trade 2: SL exit triggered by candle 22 wick even though candle 22 closed above entryOpen
		expect(exit.closedQuantity).toBeCloseTo(entry.fill.quantity);
		expect(result.value.finalPortfolio.positionQuantity).toBe(0);
	}, 15_000);

	const shortEntryScenario = () => {
		const candles: Candle[] = [];
		let price = 100;
		for (let i = 0; i < 20; i += 1) {
			const delta = i % 3 === 2 ? 0.15 : -0.25;
			const open = price;
			const close = price + delta;
			candles.push(
				makeCandle(
					i,
					open,
					Math.max(open, close) + 0.08,
					Math.min(open, close) - 0.08,
					close,
				),
			);
			price = close;
		}
		// Candle 20: SELL short signal fires here
		const c20Open = price;
		const c20Close = price + 0.05;
		candles.push(makeCandle(20, c20Open, c20Close + 0.05, c20Open - 0.05, c20Close));
		// Candle 21: short fills at open = c20Close
		const entryOpen = c20Close;
		candles.push(
			makeCandle(21, entryOpen, entryOpen + 0.1, entryOpen - 0.15, entryOpen - 0.08),
		);
		// Candle 22: drops 1.5% (hits 5m TP capped at 105 bps)
		const tpClose = entryOpen * 0.985;
		candles.push(
			makeCandle(22, entryOpen - 0.1, entryOpen - 0.05, tpClose - 0.1, tpClose),
		);
		// Candle 23: TP close fills at open = tpClose
		candles.push(makeCandle(23, tpClose, tpClose + 0.1, tpClose - 0.1, tpClose));

		const registry = makeRegistry((prefix) => {
			if (prefix.length === 21) {
				const sell = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "SELL",
					confidence: 1,
					suggestedSize: 20,
					reasonCode: "EMA_CROSS_DOWN",
				});
				return sell.ok ? [sell.value] : [];
			}
			return [];
		});

		const config = baseConfig(registry, {
			paperSignalPolicy: {
				enabled: true,
				allowShort: true,
				executionStyle: "MARKET",
				policy: {
					climaxRsiLowMultiMinute: 15,
					climaxAtrMultMultiMinute: 4,
				},
			},
		});
		return { candles, config };
	};

	describe("NEXT_PRIMARY_CLOSE", () => {
		const atClose = (config: BacktestConfig) => ({
			...config.paperSignalPolicy!,
			executionStyle: "LIMIT_PASSIVE" as const,
			passiveExecution: "NEXT_PRIMARY_CLOSE" as const,
		});

		it.each([
			{ count: 21, outcome: "PENDING" },
			{ count: 23, outcome: "EXPIRED" },
		])("preserves cash and fees when an entry is $outcome", async ({ count, outcome }) => {
			const { candles, config } = longEntryScenario();
			const price = candles[20]!.close;
			// Only candle 22 crosses the limit, after expiration.
			candles[21] = makeCandle(21, price + 1, price + 2, price + 0.1, price + 1);
			const result = await replayBacktest(candles.slice(0, count), {
				...config,
				paperSignalPolicy: atClose(config),
			});
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.value).toMatchObject({
				passiveExecution: {
					convention: "NEXT_PRIMARY_CLOSE",
					orders: [{ decisionClose: candles[20]!.start + FIVE_MIN, outcome }],
				},
				trades: [],
				metrics: { fees: 0 },
				finalPortfolio: { cash: config.initialCapital, positionQuantity: 0, averagePrice: 0 },
			});
		}, 15_000);

		it("settles a last-minute touch at the primary close using only maker costs for the spot cap", async () => {
			const { candles, config } = longEntryScenario();
			const limit = candles[20]!.close;
			// The entry wick crosses the stop too. Only the wick on candle 22 may trigger it.
			candles[21] = makeCandle(21, limit + 0.2, limit + 0.25, limit * 0.99, limit + 0.08);
			const executionIntervalMs = FIVE_MIN / 5;
			const executionCandles = candles.flatMap((bar) => Array.from({ length: 5 }, (_, i) => ({
				...bar,
				start: bar.start + i * executionIntervalMs,
				...(i < 4 ? { high: bar.open, low: bar.open, close: bar.open, volume: 0 } : {}),
			})));
			const initialCapital = 1_000;
			const result = await replayBacktest(candles, {
				...config,
				initialCapital,
				paperSignalPolicy: { ...atClose(config), allowShort: false },
			}, undefined, { executionCandles, executionIntervalMs });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const { trades, equityCurve, passiveExecution } = result.value;
			expect(trades).toHaveLength(2);
			const { fill } = trades[0]!;
			const feeRate = config.broker.makerFeeBps! / 10_000;
			expect(passiveExecution?.orders).toMatchObject([{
				clientOrderId: fill.clientOrderId,
				decisionClose: candles[21]!.start,
				outcome: "FILLED",
			}]);
			expect(fill.executedAt).toBe(candles[22]!.start);
			expect(fill.price).toBe(limit);
			expect(fill.quantity).toBeCloseTo(initialCapital / (limit * (1 + feeRate)), 10);
			expect(fill.fee).toBeCloseTo(fill.quantity * limit * feeRate, 10);
			expect(result.value.diagnostics.allocation).toMatchObject({
				spotInexecutableCount: 0, riskRejectedCount: 0, riskRejectionRate: 0,
			});
			expect(equityCurve[20]).toEqual({ at: candles[21]!.start, equity: initialCapital });
			expect(equityCurve[21]!.at).toBe(fill.executedAt);
			expect(equityCurve[21]!.equity).toBeCloseTo(fill.quantity * candles[21]!.close, 9);
			expect(trades[1]!.fill.executedAt).toBe(candles[23]!.start);
		}, 15_000);

		it.each(["LONG", "SHORT"])("cancels the %s exit limit on double contact and pays taker fees once", async (side) => {
			const { candles, config } = side === "LONG" ? longEntryScenario() : shortEntryScenario();
			const sign = side === "LONG" ? 1 : -1;
			const price = candles[20]!.close;
			const target = price * (1 + sign * 0.02);
			// Close through TP, then touch both the exit limit and the prior stop.
			candles[22] = makeCandle(22, price, Math.max(price, target), Math.min(price, target), target);
			candles[23] = makeCandle(23, target, price * 1.02, price * 0.98, target);
			candles.push(makeCandle(24, price, price + 0.1, price - 0.1, price));
			const result = await replayBacktest(candles, { ...config, paperSignalPolicy: atClose(config) });
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const { trades, finalPortfolio, passiveExecution, metrics } = result.value;
			expect(passiveExecution?.orders).toMatchObject([
				{ outcome: "FILLED" },
				{ outcome: "CANCELLED", decisionClose: candles[23]!.start },
			]);
			expect(trades).toHaveLength(2);
			const exit = trades[1]!.fill;
			expect(exit.executedAt).toBe(candles[24]!.start);
			expect(exit.price).toBeCloseTo(price * (1 - sign * config.broker.slippageBps / 10_000), 10);
			expect(exit.fee).toBeCloseTo(exit.price * exit.quantity * config.broker.feeBps / 10_000, 10);
			expect(metrics.fees).toBeCloseTo(trades[0]!.fill.fee + exit.fee, 10);
			expect(finalPortfolio.positionQuantity).toBe(0);
		}, 15_000);

		it("checks the short limit notional against risk before accepting the order", async () => {
			const { candles, config } = shortEntryScenario();
			const price = candles[20]!.close;
			candles[21] = makeCandle(21, price, price + 1, price - 0.1, price);
			// A 1,000 order at the close would fill at 1,002 at the ask.
			const result = await replayBacktest(candles.slice(0, 22), {
				...config,
				maxDecisionNotional: 1_000,
				risk: { ...config.risk, maxOrderNotional: 1_000.01 },
				paperSignalPolicy: {
					...atClose(config),
					policy: { ...config.paperSignalPolicy!.policy, syntheticPassiveHalfSpreadBps: 20 },
				},
			});
			expect(result).toMatchObject({
				ok: true,
				value: {
					trades: [],
					passiveExecution: { orders: [] },
					diagnostics: { allocation: { riskRejectionReasons: { ORDER_NOTIONAL_LIMIT: 1 } } },
				},
			});
		}, 15_000);

		it("rejects incompatible execution, funding and bracket settings even in spot mode", async () => {
			const { candles, config } = longEntryScenario();
			const policy = { ...atClose(config), allowShort: false };
			const conflicts: Partial<BacktestConfig>[] = [
				{ paperSignalPolicy: { ...policy, executionStyle: "MARKET" } },
				{ broker: { ...config.broker, makerFeeBps: Number.NaN } },
				{ broker: { ...config.broker, feeBps: 10_000 } },
				{ broker: { ...config.broker, slippageBps: -1 } },
				// A zero bid would otherwise turn the limit into a market order.
				{ paperSignalPolicy: { ...policy, policy: { syntheticPassiveHalfSpreadBps: 10_000 } } },
				{ fundingRates: candles.map(() => 0) },
				{ protectiveExit: { mode: "FIXED_BPS", stopLossBps: 50, takeProfitBps: 150 } },
			];
			for (const conflict of conflicts) {
				const result = await replayBacktest(candles, { ...config, paperSignalPolicy: policy, ...conflict });
				expect(result).toMatchObject({ ok: false, error: { code: "INVALID_BACKTEST_CONFIG" } });
			}
		});
	});

	it.each([
		{ side: "LONG", favorableBps: 20, wins: 1 },
		{ side: "SHORT", favorableBps: 20, wins: 1 },
		{ side: "LONG", favorableBps: 4, wins: 0 },
		{ side: "SHORT", favorableBps: 4, wins: 0 },
	] as const)("marks the final $side after a favorable $favorableBps bps move in the v2 report (INV-11/26)", async ({ side, favorableBps, wins }) => {
		const { candles, config } = side === "LONG" ? longEntryScenario() : shortEntryScenario();
		const sign = side === "LONG" ? 1 : -1;
		const open = candles[21]!.open;
		const close = open * (1 + sign * favorableBps / 10_000);
		// Stop the replay on the entry bar. A 4 bps move cannot offset 2 bps slippage + 6 bps fees.
		const last = makeCandle(21, open, Math.max(open, close) + 0.02, Math.min(open, close) - 0.02, close);
		const result = await replayBacktest([...candles.slice(0, 21), last], {
			...config,
			paperSignalPolicy: { ...config.paperSignalPolicy!, executionStyle: "MARKET" },
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const { trades, metrics, finalPortfolio, equityCurve } = result.value;
		expect(trades).toHaveLength(1);
		const { fill, closedQuantity } = trades[0]!;
		const signedQuantity = sign * fill.quantity;
		const entryPrice = open * (1 + sign * config.broker.slippageBps / 10_000);
		const fee = entryPrice * fill.quantity * config.broker.feeBps / 10_000;
		const pnl = signedQuantity * (close - entryPrice) - fee;
		expect(finalPortfolio.positionQuantity).toBe(signedQuantity);
		expect(closedQuantity).toBe(0);
		expect(fill.price).toBeCloseTo(entryPrice, 10);
		expect(equityCurve.at(-1)?.equity).toBeCloseTo(config.initialCapital + pnl, 9);
		expect(metrics.winRate).toBe(0);
		expect(metrics.profitFactor).toBeNull();
		expect(metrics.grossTradedNotional).toBeCloseTo(entryPrice * fill.quantity, 9);

		// The buy-and-hold benchmark uses the same window and entry costs.
		const buyPrice = candles[0]!.open * (1 + config.broker.slippageBps / 10_000);
		const totalReturn = close / (buyPrice * (1 + config.broker.feeBps / 10_000)) - 1;
		const report = evaluateV2("ema-cross", metrics, {
			pnl: config.initialCapital * totalReturn,
			totalReturn,
		});
		expect(report.ok).toBe(true);
		if (!report.ok) return;
		const { primary } = report.value;
		expect(primary.feesUsd).toBeCloseTo(fee, 10);
		expect(primary.pnlUsd).toBeCloseTo(pnl, 9);
		expect(primary.realizedPnlUsd).toBe(0);
		expect(primary.unrealizedPnlUsd).toBeCloseTo(pnl, 9);
		expect(primary.winRateLiquidative).toBe(wins);
	}, 15_000);

	it("supports paper short opening and closing when allowShort is enabled", async () => {
		const { candles, config } = shortEntryScenario();
		const result = await replayBacktest(candles, config);

		expect(result.ok).toBe(true);
		if (!result.ok) return;

		expect(result.value.trades.length).toBe(2);
		expect(result.value.trades[1]!.realizedPnl).toBeGreaterThan(0);
		expect(result.value.finalPortfolio.positionQuantity).toBe(0);
	}, 15_000);

	it("keeps legacy backtests bit-identical when paperSignalPolicy is omitted", async () => {
		const candles: Candle[] = [];
		for (let i = 0; i < 22; i += 1) {
			const c = 100 + i * 0.05;
			candles.push(makeCandle(i, c - 0.02, c + 0.03, c - 0.03, c));
		}
		const registry = makeRegistry((prefix) => {
			if (prefix.length === 21) {
				const buy = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "BUY",
					confidence: 1,
					suggestedSize: 25,
					reasonCode: "EMA_CROSS_UP",
				});
				return buy.ok ? [buy.value] : [];
			}
			return [];
		});

		const result = await replayBacktest(candles, baseConfig(registry));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.trades.length).toBe(1);
		// Without paperSignalPolicy, full requested notional (~$2,525) is filled without 6 bps cap
		expect(result.value.trades[0]!.fill.quantity).toBeCloseTo(25);
	}, 15_000);

	it("does not fill a LIMIT_PASSIVE BUY order when the execution candle never crosses limitPrice (INV-PSP8/INV-PSP9)", async () => {
		const candles: Candle[] = [];
		let price = 100;
		for (let i = 0; i < 20; i += 1) {
			const delta = i % 3 === 2 ? -0.15 : 0.25;
			const open = price;
			const close = price + delta;
			candles.push(
				makeCandle(
					i,
					open,
					Math.max(open, close) + 0.08,
					Math.min(open, close) - 0.08,
					close,
				),
			);
			price = close;
		}
		// Candle 20: BUY signal fires here with syntheticPassiveHalfSpreadBps = 50 -> limitPrice = close * 0.995
		const c20Close = price - 0.05;
		candles.push(makeCandle(20, price, price + 0.05, c20Close - 0.05, c20Close));
		// Candle 21: gaps up and stays strictly above limitPrice (low = c20Close > c20Close * 0.995)
		candles.push(
			makeCandle(21, c20Close + 0.2, c20Close + 0.5, c20Close, c20Close + 0.4),
		);

		const registry = makeRegistry((prefix) => {
			if (prefix.length === 21) {
				const buy = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "BUY",
					confidence: 1,
					suggestedSize: 20,
					reasonCode: "EMA_CROSS_UP",
				});
				return buy.ok ? [buy.value] : [];
			}
			return [];
		});

		const result = await replayBacktest(
			candles,
			baseConfig(registry, {
				paperSignalPolicy: {
					enabled: true,
					allowShort: true,
					executionStyle: "LIMIT_PASSIVE",
					policy: {
						climaxRsiHighMultiMinute: 85,
						climaxAtrMultMultiMinute: 4,
						syntheticPassiveHalfSpreadBps: 50,
					},
				},
			}),
		);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.trades).toHaveLength(0);
		expect(result.value.finalPortfolio.positionQuantity).toBe(0);
	}, 15_000);

	it("rejects allowShort combined with long-only protectiveExit fail-closed", async () => {
		const candles = Array.from({ length: 20 }, (_, i) =>
			makeCandle(i, 100, 101, 99, 100.5),
		);
		const result = await replayBacktest(
			candles,
			baseConfig(makeRegistry(() => []), {
				protectiveExit: {
					mode: "FIXED_BPS",
					stopLossBps: 50,
					takeProfitBps: 150,
				},
				paperSignalPolicy: {
					enabled: true,
					allowShort: true,
				},
			}),
		);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error.code).toBe("INVALID_BACKTEST_CONFIG");
		}
	});

	it("scales executed notional past the low-confidence ceiling when atrAdaptiveMode is enabled (INV-PSP11/13)", async () => {
		const { candles, config } = longEntryScenario();
		const lowConfRegistry = makeRegistry((prefix) => {
			if (prefix.length === 21) {
				const buy = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "BUY",
					confidence: 0.12,
					suggestedSize: 4_000 / prefix.at(-1)!.close,
					reasonCode: "EMA_CROSS_UP",
				});
				return buy.ok ? [buy.value] : [];
			}
			return [];
		});

		const basePolicy = config.paperSignalPolicy!.policy!;
		const withoutAdaptive = await replayBacktest(candles, {
			...config,
			strategies: lowConfRegistry,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				passiveExecution: "NEXT_PRIMARY_CLOSE",
				policy: { ...basePolicy, riskBudgetEquityRatio: 0.003 },
			},
		});
		const withAdaptive = await replayBacktest(candles, {
			...config,
			strategies: lowConfRegistry,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				passiveExecution: "NEXT_PRIMARY_CLOSE",
				policy: { ...basePolicy, riskBudgetEquityRatio: 0.003, atrAdaptiveMode: true },
			},
		});

		expect(withoutAdaptive.ok).toBe(true);
		expect(withAdaptive.ok).toBe(true);
		if (!withoutAdaptive.ok || !withAdaptive.ok) return;
		const notionalWithout =
			withoutAdaptive.value.trades[0]!.fill.price *
			withoutAdaptive.value.trades[0]!.fill.quantity;
		const notionalWith =
			withAdaptive.value.trades[0]!.fill.price *
			withAdaptive.value.trades[0]!.fill.quantity;
		expect(notionalWithout).toBeLessThan(600);
		expect(notionalWith).toBeGreaterThan(2_500);
	}, 15_000);

	it("closes a large ATR-scaled position via fullCloseRequested without violating allocation diagnostics", async () => {
		const { candles: baseCandles, config } = longEntryScenario();
		const lastBase = baseCandles.at(-1)!;
		const dt = baseCandles[1]!.start - baseCandles[0]!.start;
		// Append gentle downward drift bars without hitting stop-loss before index 28
		const candles = [
			...baseCandles,
			...Array.from({ length: 12 }, (_, idx) => {
				const close = lastBase.close * (1 - 0.0002 * (idx + 1));
				return {
					start: lastBase.start + (idx + 1) * dt,
					open: close + 0.01,
					high: close + 0.05,
					low: close - 0.05,
					close,
					volume: 1_000,
				};
			}),
		];

		const buyThenSmallSellRegistry = makeRegistry((prefix) => {
			const price = prefix.at(-1)!.close;
			if (prefix.length === 21) {
				const buy = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "BUY",
					confidence: 0.12,
					suggestedSize: 4_000 / price,
					reasonCode: "EMA_CROSS_UP",
				});
				return buy.ok ? [buy.value] : [];
			}
			if (prefix.length === 28) {
				const sell = createSignal({
					strategyId: "ema-cross",
					productId,
					side: "SELL",
					confidence: 0.12,
					suggestedSize: 4_000 / price,
					reasonCode: "EMA_CROSS_DOWN",
				});
				return sell.ok ? [sell.value] : [];
			}
			return [];
		});

		const basePolicy = config.paperSignalPolicy!.policy!;
		const res = await replayBacktest(candles, {
			...config,
			strategies: buyThenSmallSellRegistry,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				passiveExecution: "NEXT_PRIMARY_CLOSE",
				policy: {
					...basePolicy,
					riskBudgetEquityRatio: 0.003,
					atrAdaptiveMode: true,
				},
			},
		});

		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.value.trades.length).toBeGreaterThanOrEqual(2);
		const entryTrade = res.value.trades[0]!;
		const exitTrade = res.value.trades[1]!;
		expect(entryTrade.closedQuantity).toBe(0);
		expect(entryTrade.fill.price * entryTrade.fill.quantity).toBeGreaterThan(2_500);
		expect(exitTrade.closedQuantity).toBeCloseTo(entryTrade.fill.quantity, 8);
		expect(exitTrade.fill.quantity).toBeGreaterThanOrEqual(entryTrade.fill.quantity);
	}, 15_000);

	it("INV-PSP14 : preserves riskBudgetSizing on allowShort=false when opted in", async () => {
		const { candles, config } = longEntryScenario();
		const fullSpot = await replayBacktest(candles, {
			...config,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				allowShort: false,
			},
		});
		const cappedSpot = await replayBacktest(candles, {
			...config,
			paperSignalPolicy: {
				...config.paperSignalPolicy!,
				allowShort: false,
				riskBudgetSizing: true,
			},
		});
		expect(fullSpot.ok).toBe(true);
		expect(cappedSpot.ok).toBe(true);
		if (!fullSpot.ok || !cappedSpot.ok) return;
		const fullEntry = fullSpot.value.trades[0]!;
		const cappedEntry = cappedSpot.value.trades[0]!;
		expect(fullEntry.fill.price * fullEntry.fill.quantity).toBeGreaterThan(2_000);
		expect(cappedEntry.fill.price * cappedEntry.fill.quantity).toBeLessThan(1_500);
	}, 15_000);
});
