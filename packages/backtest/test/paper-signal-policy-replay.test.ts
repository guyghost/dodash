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

	it("supports paper short opening and closing when allowShort is enabled", async () => {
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

		const result = await replayBacktest(
			candles,
			baseConfig(registry, {
				paperSignalPolicy: {
					enabled: true,
					allowShort: true,
					executionStyle: "MARKET",
					policy: {
						climaxRsiLowMultiMinute: 15,
						climaxAtrMultMultiMinute: 4,
					},
				},
			}),
		);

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
});
