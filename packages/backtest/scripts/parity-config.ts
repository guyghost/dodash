import { createSignal, err, ok, TIMEFRAME_MILLISECONDS } from "@dodash/domain";
import type { IndicatorConfig } from "@dodash/indicators-prolog";
import {
	createBreakoutStrategy,
	createEmaCrossStrategy,
	createRsiReversionStrategy,
	createStrategyRegistry,
	type Strategy,
	type StrategyRegistry,
	withConfidenceCalibration,
	withTargetSignalNotional,
} from "@dodash/strategies";

const intervalMs = TIMEFRAME_MILLISECONDS.FIVE_MINUTE;
const products: readonly string[] = Object.freeze([
	"BTC-USD",
	"ETH-USD",
	"SOL-USD",
	"XRP-USD",
]);
const warmup: number = 200;
export const indicators: IndicatorConfig = Object.freeze({
	rsiPeriod: 14,
	emaFastPeriod: 9,
	emaSlowPeriod: 21,
	atrPeriod: 14,
	historicalVolatilityPeriod: 20,
	momentumPeriod: 10,
	returnPeriods: Object.freeze([1, 5, 20]),
	vwapPeriod: 20,
	relativeVolumePeriod: 20,
	volumeSpikeThreshold: 2,
	volumeTrendPeriod: 20,
	trendStrengthPeriod: 14,
	rsiMode: "WILDER",
	adxWarmupMultiplier: 2,
});
const portfolioRisk: Readonly<{
	maxGrossExposure: number;
	maxDailyLoss: number;
}> = Object.freeze({
	maxGrossExposure: 20_000,
	maxDailyLoss: 1_000,
});
const risk = Object.freeze({
	...portfolioRisk,
	maxOrderNotional: 2_500,
	maxPositionNotional: 10_000,
	cooldownMs: 300_000,
	stopLossBps: 50,
	takeProfitBps: 150,
	atrStopLossMultiple: 1.8,
	atrTakeProfitMultiple: 3.5,
});
const policy = Object.freeze({
	enabled: true,
	allowShort: true,
	riskBudgetSizing: true,
	executionStyle: "LIMIT_PASSIVE",
	passiveExecution: "NEXT_PRIMARY_CLOSE",
	candleLimit: warmup,
});
const common = {
	baseSize: 0.01,
	positionAware: true,
	allowShort: policy.allowShort,
};
export const strategyOptions = {
	rsi: {
		...common,
		id: "rsi-reversion",
		oversold: 30,
		overbought: 70,
		maxTrendStrength: 40,
	},
	ema: { ...common, id: "ema-cross" },
	breakout: { ...common, id: "breakout", lookback: 20, minRelativeVolume: 0.9 },
	emaBreakoutCalibration: "POWER_QUARTER",
	targetSignalNotional: 4_000,
} as const;
export const abcConfig = Object.freeze({
	products,
	intervalMs,
	warmup,
	initialCapital: 10_000,
	maxDecisionNotional: risk.maxOrderNotional,
	minNetQuantity: 1e-6,
	allowShort: policy.allowShort,
	indicators,
	portfolioRisk,
	risk,
	broker: Object.freeze({ feeBps: 6, makerFeeBps: 1, slippageBps: 2 }),
	policy,
});

function gated(strategy: Strategy, decisionStart: number): Strategy {
	const sized = withTargetSignalNotional(
		strategy,
		strategyOptions.targetSignalNotional,
	);
	return {
		id: sized.id,
		evaluate(context) {
			const last = context.candles.at(-1);
			if (last && last.start >= decisionStart) return sized.evaluate(context);
			const hold = createSignal({
				strategyId: sized.id,
				productId: context.productId,
				side: "HOLD",
				confidence: 0,
				suggestedSize: 0,
				reasonCode: "WARMUP_GATE",
			});
			return hold.ok
				? ok(hold.value)
				: err({
						code: "INVALID_STRATEGY_SIGNAL",
						strategyId: sized.id,
						cause: hold.error,
					});
		},
	};
}

export function strategies(decisionStart: number): StrategyRegistry {
	const { rsi, ema, breakout, emaBreakoutCalibration } = strategyOptions;
	const registry = createStrategyRegistry([
		gated(createRsiReversionStrategy(rsi), decisionStart),
		gated(
			withConfidenceCalibration(
				createEmaCrossStrategy(ema),
				emaBreakoutCalibration,
			),
			decisionStart,
		),
		gated(
			withConfidenceCalibration(
				createBreakoutStrategy(breakout),
				emaBreakoutCalibration,
			),
			decisionStart,
		),
	]);
	if (!registry.ok) throw new Error("INPUT");
	return registry.value;
}
