/**
 * Campagne comparative d'optimisation du paper trading
 * (protocole figé : models/paper-optimization-campaign.md).
 *
 * Exécution en lecture seule sur les données Hyperliquid archivées et hachées.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	calculateMetrics,
	prepareBacktestIndicators,
	replayBacktest,
	withConfidenceCalibration,
	withTargetSignalNotional,
	type BacktestConfig,
	type BacktestResult,
	type EquityPoint,
	type PaperTrade,
	type PreparedBacktestIndicators,
} from "@dodash/backtest";
import {
	createOrderIntent,
	createProductId,
	createSignal,
	TIMEFRAME_MILLISECONDS,
	type Candle,
	type ProductId,
	type Timeframe,
} from "@dodash/domain";
import type { IndicatorConfig } from "@dodash/indicators-prolog";
import {
	decisionCandlePnl,
	planTargetExposure,
	projectSharpe,
	TARGET_EXPOSURE_MIN_CANDLES,
	targetExposureRiskGate,
	type PaperPolicyIndicators,
	type SharpeProjection,
} from "@dodash/models";
import { executePaperOrder, type PaperPortfolio } from "@dodash/paper-execution";
import { checkRisk } from "@dodash/risk";
import {
	createBreakoutStrategy,
	createEmaCrossStrategy,
	createRsiReversionStrategy,
	createStrategyRegistry,
	type Strategy,
	type StrategyRegistry,
} from "@dodash/strategies";

const PRODUCTS = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
const SLEEVE_CAPITAL = 10_000;
const ACTIVE_WARMUP = 200;

const LIVE_INDICATORS: IndicatorConfig = Object.freeze({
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

const LIVE_BROKER = Object.freeze({
	feeBps: 6,
	slippageBps: 2,
	makerFeeBps: 1,
});

const baseRisk = (maxOrderNotional = 2_500) =>
	Object.freeze({
		maxOrderNotional,
		maxPositionNotional: 10_000,
		maxGrossExposure: 20_000,
		maxDailyLoss: 1_000,
		cooldownMs: 300_000,
		stopLossBps: 50,
		takeProfitBps: 150,
		atrStopLossMultiple: 1.8,
		atrTakeProfitMultiple: 3.5,
	});

const P7_RISK = Object.freeze({
	maxOrderNotional: 1e12,
	maxPositionNotional: 1e12,
	maxGrossExposure: 1e12,
	maxDailyLoss: 2_500,
	cooldownMs: 0,
	stopLossBps: 150,
	takeProfitBps: 300,
});

interface DatasetPayload {
	readonly timeframe: Timeframe;
	readonly intervalMs: number;
	readonly startAt: number;
	readonly endAt: number;
	readonly candleCount: number;
	readonly products: Readonly<Record<string, readonly Candle[]>>;
}

interface ManifestFile {
	readonly timeframes: Readonly<
		Record<
			string,
			{
				readonly file: string;
				readonly sha256: string;
				readonly intervalMs: number;
			}
		>
	>;
}

const withWarmupGate = (
	strategy: Strategy,
	decisionStartAt?: number,
): Strategy =>
	decisionStartAt === undefined
		? strategy
		: Object.freeze({
				id: strategy.id,
				evaluate: (context) => {
					const latest = context.candles.at(-1);
					if (latest !== undefined && latest.start < decisionStartAt) {
						const hold = createSignal({
							strategyId: strategy.id,
							productId: context.productId,
							side: "HOLD",
							confidence: 0,
							suggestedSize: 0,
							reasonCode: "WARMUP_GATE",
						});
						return hold.ok
							? ({ ok: true as const, value: hold.value })
							: ({
									ok: false as const,
									error: {
										code: "INVALID_STRATEGY_SIGNAL" as const,
										strategyId: strategy.id,
										cause: hold.error,
									},
								});
					}
					return strategy.evaluate(context);
				},
			});

const buildStrategyRegistry = (
	includeBreakout: boolean,
	allowShort: boolean,
	decisionStartAt?: number,
): StrategyRegistry => {
	const strategies: Strategy[] = [
		withWarmupGate(
			withTargetSignalNotional(
				createRsiReversionStrategy({
					id: "rsi-reversion",
					oversold: 30,
					overbought: 70,
					baseSize: 0.01,
					maxTrendStrength: 40,
					positionAware: true,
					...(allowShort ? { allowShort: true } : {}),
				}),
				4_000,
			),
			decisionStartAt,
		),
		withWarmupGate(
			withTargetSignalNotional(
				withConfidenceCalibration(
					createEmaCrossStrategy({
						id: "ema-cross",
						baseSize: 0.01,
						positionAware: true,
						...(allowShort ? { allowShort: true } : {}),
					}),
					"POWER_QUARTER",
				),
				4_000,
			),
			decisionStartAt,
		),
	];
	if (includeBreakout) {
		strategies.push(
			withWarmupGate(
				withTargetSignalNotional(
					withConfidenceCalibration(
						createBreakoutStrategy({
							id: "breakout",
							lookback: 20,
							minRelativeVolume: 0.9,
							baseSize: 0.01,
							positionAware: true,
							...(allowShort ? { allowShort: true } : {}),
						}),
						"POWER_QUARTER",
					),
					4_000,
				),
				decisionStartAt,
			),
		);
	}
	const registry = createStrategyRegistry(strategies);
	if (!registry.ok) throw new Error("Invalid strategy registry");
	return registry.value;
};

interface ArmASpec {
	readonly id: string;
	readonly timeframe: "FIVE_MINUTE" | "FIFTEEN_MINUTE" | "ONE_HOUR";
	readonly includeBreakout: boolean;
	readonly allowShort: boolean;
	readonly passiveNextClose: boolean;
	readonly disableFiveMinTpCap: boolean;
	readonly atrAdaptiveMode?: boolean;
	readonly riskBudgetEquityRatio?: number;
	readonly maxDecisionNotional?: number;
}

const ARM_A_SPECS: readonly ArmASpec[] = [
	{
		id: "A0_5M_LEGACY",
		timeframe: "FIVE_MINUTE",
		includeBreakout: true,
		allowShort: true,
		passiveNextClose: false,
		disableFiveMinTpCap: false,
	},
	{
		id: "A0_5M_LIVE",
		timeframe: "FIVE_MINUTE",
		includeBreakout: true,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A0_5M_NO_TP_CAP",
		timeframe: "FIVE_MINUTE",
		includeBreakout: true,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: true,
	},
	{
		id: "A0_5M_NO_BRK",
		timeframe: "FIVE_MINUTE",
		includeBreakout: false,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A1_15M_DEFAULT",
		timeframe: "FIFTEEN_MINUTE",
		includeBreakout: true,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A1_15M_NO_BRK",
		timeframe: "FIFTEEN_MINUTE",
		includeBreakout: false,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A2_1H_DEFAULT",
		timeframe: "ONE_HOUR",
		includeBreakout: true,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A2_1H_NO_BRK",
		timeframe: "ONE_HOUR",
		includeBreakout: false,
		allowShort: true,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
	{
		id: "A2_1H_SPOT_NO_BRK",
		timeframe: "ONE_HOUR",
		includeBreakout: false,
		allowShort: false,
		passiveNextClose: true,
		disableFiveMinTpCap: false,
	},
];

interface WindowStats {
	readonly window: string;
	readonly startIso: string;
	readonly endIso: string;
	readonly bars: number;
	readonly openingCapital: number;
	readonly finalEquity: number;
	readonly pnlUsd: number;
	readonly totalReturn: number;
	readonly realizedPnlUsd: number;
	readonly feesUsd: number;
	readonly closedTrades: number;
	readonly winningTrades: number;
	readonly winRate: number;
	readonly profitFactor: number | null;
	readonly avgEntryNotionalUsd: number | null;
	readonly avgEntryPctOfSleeve: number | null;
	readonly maxDrawdown: number;
	readonly sharpeLegacy252: number;
	readonly sharpeCalendar365: SharpeProjection;
	readonly passiveStats: {
		readonly filled: number;
		readonly expired: number;
		readonly cancelled: number;
		readonly pending: number;
	} | null;
	readonly benchmark: {
		readonly totalReturn: number;
		readonly pnlUsd: number;
		readonly maxDrawdown: number;
		readonly sharpeCalendar365: SharpeProjection;
	};
}

const computeMaxDrawdown = (
	points: readonly EquityPoint[],
	initialEquity: number,
): number => {
	let peak = initialEquity;
	let maxDd = 0;
	for (const pt of points) {
		peak = Math.max(peak, pt.equity);
		const dd = peak > 0 ? (peak - pt.equity) / peak : 0;
		maxDd = Math.max(maxDd, dd);
	}
	return maxDd;
};

const evaluateBenchmarkSlice = (
	candlesByProduct: Readonly<Record<string, readonly Candle[]>>,
	products: readonly string[],
	anchorIdx: number,
	endIdx: number,
	intervalMs: number,
	feeBps: number,
	slippageBps: number,
	totalCapital: number,
): WindowStats["benchmark"] => {
	const sleeveCap = totalCapital / products.length;
	const costMult =
		(1 + slippageBps / 10_000) * (1 + feeBps / 10_000);
	const qtyByProduct = Object.fromEntries(
		products.map((p) => {
			const entryPrice = candlesByProduct[p]![anchorIdx]!.close;
			return [p, sleeveCap / (entryPrice * costMult)];
		}),
	);
	const curve: EquityPoint[] = [
		{
			at: candlesByProduct[products[0]!]![anchorIdx]!.start + intervalMs,
			equity: totalCapital,
		},
	];
	for (let i = anchorIdx + 1; i <= endIdx; i += 1) {
		let eq = 0;
		for (const p of products) {
			eq += qtyByProduct[p]! * candlesByProduct[p]![i]!.close;
		}
		curve.push({
			at: candlesByProduct[products[0]!]![i]!.start + intervalMs,
			equity: eq,
		});
	}
	const finalEq = curve.at(-1)!.equity;
	return {
		totalReturn: finalEq / totalCapital - 1,
		pnlUsd: finalEq - totalCapital,
		maxDrawdown: computeMaxDrawdown(curve, totalCapital),
		sharpeCalendar365: projectSharpe(curve, {
			kind: "CALENDAR_365",
			intervalMs,
		}),
	};
};

const summarizeArmASlice = (
	window: string,
	resultsByProduct: Readonly<Record<string, BacktestResult>>,
	candlesByProduct: Readonly<Record<string, readonly Candle[]>>,
	anchorIdx: number,
	endIdx: number,
	intervalMs: number,
): WindowStats => {
	const products = PRODUCTS;
	const totalCapital = products.length * SLEEVE_CAPITAL;

	// Anchor timestamps from consolidated results
	const anchorAt = resultsByProduct[products[0]]!.equityCurve[anchorIdx]!.at;
	const endAt = resultsByProduct[products[0]]!.equityCurve[endIdx]!.at;

	let rawAnchorSum = 0;
	for (const p of products) {
		rawAnchorSum += resultsByProduct[p]!.equityCurve[anchorIdx]!.equity;
	}
	const scale = totalCapital / rawAnchorSum;

	const consolidatedCurve: EquityPoint[] = [];
	for (let idx = anchorIdx; idx <= endIdx; idx += 1) {
		let rawSum = 0;
		for (const p of products) {
			rawSum += resultsByProduct[p]!.equityCurve[idx]!.equity;
		}
		consolidatedCurve.push({
			at: resultsByProduct[products[0]]!.equityCurve[idx]!.at,
			equity: rawSum * scale,
		});
	}

	const sliceTrades: PaperTrade[] = [];
	const openingNotionals: number[] = [];
	for (const p of products) {
		for (const trade of resultsByProduct[p]!.trades) {
			if (trade.fill.executedAt > anchorAt && trade.fill.executedAt <= endAt) {
				sliceTrades.push(trade);
				if (trade.closedQuantity === 0) {
					openingNotionals.push(trade.fill.price * trade.fill.quantity);
				}
			}
		}
	}

	const closed = sliceTrades.filter((t) => t.closedQuantity > 0);
	const wins = closed.filter((t) => t.realizedPnl > 0);
	const grossProfit = wins.reduce((s, t) => s + t.realizedPnl, 0);
	const grossLoss = Math.abs(
		closed
			.filter((t) => t.realizedPnl < 0)
			.reduce((s, t) => s + t.realizedPnl, 0),
	);
	const realizedPnlUsd = closed.reduce((s, t) => s + t.realizedPnl, 0);
	const feesUsd = sliceTrades.reduce((s, t) => s + t.fill.fee, 0);
	const finalEquity = consolidatedCurve.at(-1)!.equity;
	const pnlUsd = finalEquity - totalCapital;
	const totalReturn = pnlUsd / totalCapital;
	const metrics = calculateMetrics(consolidatedCurve, sliceTrades, totalCapital, 0);
	const sharpeCalendar365 = projectSharpe(consolidatedCurve, {
		kind: "CALENDAR_365",
		intervalMs,
	});

	let passiveStats: WindowStats["passiveStats"] = null;
	if (resultsByProduct[products[0]]!.passiveExecution !== undefined) {
		let filled = 0;
		let expired = 0;
		let cancelled = 0;
		let pending = 0;
		for (const p of products) {
			for (const entry of resultsByProduct[p]!.passiveExecution!.orders) {
				const settleAt = entry.decisionClose + intervalMs;
				if (settleAt > anchorAt && settleAt <= endAt) {
					if (entry.outcome === "FILLED") filled += 1;
					else if (entry.outcome === "EXPIRED") expired += 1;
					else if (entry.outcome === "CANCELLED") cancelled += 1;
					else pending += 1;
				}
			}
		}
		passiveStats = { filled, expired, cancelled, pending };
	}

	const avgEntryNotionalUsd =
		openingNotionals.length === 0
			? null
			: openingNotionals.reduce((s, x) => s + x, 0) / openingNotionals.length;

	return {
		window,
		startIso: new Date(anchorAt).toISOString(),
		endIso: new Date(endAt).toISOString(),
		bars: endIdx - anchorIdx,
		openingCapital: totalCapital,
		finalEquity,
		pnlUsd,
		totalReturn,
		realizedPnlUsd,
		feesUsd,
		closedTrades: closed.length,
		winningTrades: wins.length,
		winRate: closed.length === 0 ? 0 : wins.length / closed.length,
		profitFactor: grossLoss === 0 ? (grossProfit > 0 ? null : null) : grossProfit / grossLoss,
		avgEntryNotionalUsd,
		avgEntryPctOfSleeve:
			avgEntryNotionalUsd === null ? null : avgEntryNotionalUsd / SLEEVE_CAPITAL,
		maxDrawdown: computeMaxDrawdown(consolidatedCurve, totalCapital),
		sharpeLegacy252: metrics.sharpe,
		sharpeCalendar365,
		passiveStats,
		benchmark: evaluateBenchmarkSlice(
			candlesByProduct,
			products,
			anchorIdx,
			endIdx,
			intervalMs,
			LIVE_BROKER.feeBps,
			LIVE_BROKER.slippageBps,
			totalCapital,
		),
	};
};

const splitIndices = (candleCount: number) => {
	const active = candleCount - ACTIVE_WARMUP;
	const splitIdx = ACTIVE_WARMUP + Math.floor(active * 0.6);
	return { anchorFull: ACTIVE_WARMUP - 1, splitIdx, endIdx: candleCount - 1 };
};

const runArmASegment = async (
	spec: ArmASpec,
	dataset: DatasetPayload,
	preparedByProduct: Readonly<Record<string, PreparedBacktestIndicators>>,
	leaderByStart: Readonly<Record<number, PaperPolicyIndicators>>,
	sliceStartIdx: number,
	decisionIdx: number,
	sliceEndIdx: number,
	preparedAlreadySliced = false,
): Promise<{
	readonly results: Readonly<Record<string, BacktestResult>>;
	readonly slicedProducts: Readonly<Record<string, readonly Candle[]>>;
	readonly anchorLocalIdx: number;
	readonly endLocalIdx: number;
}> => {
	const results: Record<string, BacktestResult> = {};
	const slicedProducts: Record<string, readonly Candle[]> = {};
	const decisionStartAt = dataset.products["BTC-USD"]![decisionIdx]!.start;
	const strategies = buildStrategyRegistry(
		spec.includeBreakout,
		spec.allowShort,
		decisionStartAt,
	);
	const policyOverrides = {
		...(spec.disableFiveMinTpCap
			? {
					fiveMinuteTakeProfitCapBps: 10_000,
					fiveMinuteAtrTakeProfitMultipleCap: 100,
				}
			: {}),
		...(spec.atrAdaptiveMode ? { atrAdaptiveMode: true } : {}),
		...(spec.riskBudgetEquityRatio === undefined
			? {}
			: { riskBudgetEquityRatio: spec.riskBudgetEquityRatio }),
	};
	const maxDecision = spec.maxDecisionNotional ?? 2_500;

	for (const productStr of PRODUCTS) {
		const productId = createProductId(productStr);
		if (!productId.ok) throw new Error(`Invalid product ${productStr}`);
		const slicedCandles = dataset.products[productStr]!.slice(
			sliceStartIdx,
			sliceEndIdx + 1,
		);
		slicedProducts[productStr] = slicedCandles;
		const fullPrepared = preparedByProduct[productStr]!;
		const slicedPrepared: PreparedBacktestIndicators = preparedAlreadySliced
			? fullPrepared
			: {
					config: fullPrepared.config,
					snapshots: fullPrepared.snapshots.slice(sliceStartIdx, sliceEndIdx + 1),
				};
		const config: BacktestConfig = {
			runId: spec.id,
			agentId: "btc-usd--multi",
			productId: productId.value,
			intervalMs: dataset.intervalMs,
			initialCapital: SLEEVE_CAPITAL,
			maxDecisionNotional: maxDecision,
			minNetQuantity: 1e-6,
			indicators: LIVE_INDICATORS,
			strategies,
			risk: baseRisk(maxDecision),
			broker: LIVE_BROKER,
			paperSignalPolicy: {
				enabled: true,
				allowShort: spec.allowShort,
				riskBudgetSizing: true,
				executionStyle: "LIMIT_PASSIVE",
				...(spec.passiveNextClose
					? { passiveExecution: "NEXT_PRIMARY_CLOSE" as const }
					: {}),
				candleLimit: 200,
				...(Object.keys(policyOverrides).length > 0
					? { policy: policyOverrides }
					: {}),
				...(productStr === "BTC-USD" ? {} : { leaderIndicatorsByStart: leaderByStart }),
			},
		};
		const res = await replayBacktest(
			slicedCandles,
			config,
			slicedPrepared,
		);
		if (!res.ok) {
			throw new Error(`Replay failed for ${spec.id} ${productStr}: ${JSON.stringify(res.error)}`);
		}
		results[productStr] = res.value;
	}
	return {
		results,
		slicedProducts,
		anchorLocalIdx: decisionIdx - sliceStartIdx - 1,
		endLocalIdx: sliceEndIdx - sliceStartIdx,
	};
};

const runArmBP7 = (
	id: string,
	products: readonly string[],
	candlesByProduct: Readonly<Record<string, readonly Candle[]>>,
	broker: { readonly feeBps: number; readonly slippageBps: number },
	windows: readonly { readonly name: string; readonly startAt: number; readonly endAt: number }[],
) => {
	const baseCandles = candlesByProduct[products[0]!]!;
	const count = baseCandles.length;
	const totalCapital = products.length * SLEEVE_CAPITAL;
	const DAY_MS = TIMEFRAME_MILLISECONDS.ONE_DAY;

	const productIds: Record<string, ProductId> = {};
	for (const p of products) {
		const pid = createProductId(p);
		if (!pid.ok) throw new Error(`Invalid product ${p}`);
		productIds[p] = pid.value;
	}

	const runIndependentWindow = (
		name: string,
		effectiveAnchor: number,
		endIdx: number,
	) => {
		const sleeves: Record<string, PaperPortfolio> = Object.fromEntries(
			products.map((p) => [
				p,
				{ cash: SLEEVE_CAPITAL, positionQuantity: 0, averagePrice: 0 },
			]),
		);
		const anchorDay = baseCandles[effectiveAnchor]!.start;
		const curve: EquityPoint[] = [{ at: anchorDay + DAY_MS, equity: totalCapital }];
		const exposures: number[] = [];
		let orderCount = 0;
		let totalFees = 0;

		// Preceding candles before `effectiveAnchor + 1` are used strictly for warmup (zero orders).
		for (let i = effectiveAnchor + 1; i <= endIdx; i += 1) {
			const day = baseCandles[i]!.start;
			let totalEq = 0;
			let totalPosNotional = 0;

			for (const p of products) {
				const candle = candlesByProduct[p]![i]!;
				let sleeve = sleeves[p]!;
				if (i >= TARGET_EXPOSURE_MIN_CANDLES - 1) {
					const candleWindow = candlesByProduct[p]!.slice(
						Math.max(0, i - TARGET_EXPOSURE_MIN_CANDLES + 1),
						i + 1,
					);
					const decision = planTargetExposure({
						candles: candleWindow,
						positionQuantity: sleeve.positionQuantity,
						cash: sleeve.cash,
						feeBps: broker.feeBps,
						slippageBps: broker.slippageBps,
						costAwareRebalance: true,
					});
					if (decision.side !== "HOLD") {
						const intent = createOrderIntent({
							clientOrderId: `${id}-${name}-${p}-${day}`,
							decisionId: `${id}-${name}-${p}-${day}`,
							strategyIds: ["target-exposure"],
							productId: productIds[p]!,
							side: decision.side,
							type: "MARKET",
							quantity: decision.quantity,
							limitPrice: null,
						});
						if (intent.ok) {
							const gate = targetExposureRiskGate(
								decision.side,
								0,
								decisionCandlePnl(candleWindow, sleeve.positionQuantity),
							);
							const risk = checkRisk(
								intent.value,
								{
									marketPrice: candle.close,
									currentPositionQuantity: sleeve.positionQuantity,
									otherExposureNotional: 0,
									dailyPnl: gate.dailyPnlForRisk,
									lastTradeAt: null,
									now: day,
									killSwitchActive: false,
								},
								P7_RISK,
							);
							if (risk.ok && risk.value.status === "APPROVED") {
								const exec = executePaperOrder(
									sleeve,
									intent.value,
									candle.close,
									day + DAY_MS,
									broker,
								);
								if (exec.ok) {
									sleeve = exec.value.portfolio;
									sleeves[p] = sleeve;
									orderCount += 1;
									totalFees += exec.value.trade.fill.fee;
								}
							}
						}
					}
				}
				const posNotional = sleeve.positionQuantity * candle.close;
				totalPosNotional += posNotional;
				totalEq += sleeve.cash + posNotional;
			}
			curve.push({ at: day + DAY_MS, equity: totalEq });
			exposures.push(totalEq > 0 ? totalPosNotional / totalEq : 0);
		}

		const finalEquity = curve.at(-1)!.equity;
		const totalReturn = finalEquity / totalCapital - 1;
		const days = curve.length - 1;
		const years = days / 365;
		const cagr = years > 0 ? (finalEquity / totalCapital) ** (1 / years) - 1 : 0;
		const avgExposure =
			exposures.length > 0
				? exposures.reduce((s, x) => s + x, 0) / exposures.length
				: 0;
		const sharpeCalendar365 = projectSharpe(curve, {
			kind: "CALENDAR_365",
			intervalMs: DAY_MS,
		});
		const benchmark = evaluateBenchmarkSlice(
			candlesByProduct,
			products,
			effectiveAnchor,
			endIdx,
			DAY_MS,
			broker.feeBps,
			broker.slippageBps,
			totalCapital,
		);
		return {
			summary: {
				window: name,
				startIso: new Date(curve[0]!.at).toISOString(),
				endIso: new Date(curve.at(-1)!.at).toISOString(),
				days,
				openingCapital: totalCapital,
				finalEquity,
				pnlUsd: finalEquity - totalCapital,
				totalReturn,
				cagr,
				avgExposure,
				maxDrawdown: computeMaxDrawdown(curve, totalCapital),
				sharpeCalendar365,
				orders: orderCount,
				feesUsd: totalFees,
				benchmark,
			},
			orderCount,
			totalFees,
		};
	};

	const fullAnchor = TARGET_EXPOSURE_MIN_CANDLES - 2;
	const fullEnd = count - 1;
	const fullRun = runIndependentWindow("P7_FULL", fullAnchor, fullEnd);

	const subRuns = windows.map((w) => {
		const firstActiveIdx = baseCandles.findIndex(
			(c) => c.start + DAY_MS >= w.startAt,
		);
		if (firstActiveIdx < 0) {
			throw new Error(
				`No daily candle closes at or after ${new Date(w.startAt).toISOString()}`,
			);
		}
		const effectiveAnchor = Math.max(fullAnchor, firstActiveIdx - 1);
		let endIdx = -1;
		for (let i = 0; i < count; i += 1) {
			if (baseCandles[i]!.start + DAY_MS <= w.endAt) {
				endIdx = i;
			}
		}
		if (endIdx <= effectiveAnchor) {
			throw new Error(
				`Invalid P7 sub-window ${w.name}: anchor=${effectiveAnchor}, end=${endIdx}`,
			);
		}
		return runIndependentWindow(w.name, effectiveAnchor, endIdx).summary;
	});

	return {
		id,
		products,
		broker,
		totalOrders: fullRun.orderCount,
		totalFeesUsd: fullRun.totalFees,
		windows: [fullRun.summary, ...subRuns],
	};
};

const passesOosGate = (stats: WindowStats): { readonly ok: boolean; readonly reasons: readonly string[] } => {
	const reasons: string[] = [];
	if (stats.closedTrades < 30) reasons.push(`closedTrades=${stats.closedTrades}<30`);
	if (stats.pnlUsd <= 0) reasons.push(`pnl=${stats.pnlUsd.toFixed(2)}<=0`);
	if (stats.profitFactor === null || stats.profitFactor <= 1.15) {
		reasons.push(`pf=${stats.profitFactor?.toFixed(2) ?? "null"}<=1.15`);
	}
	if (!stats.sharpeCalendar365.ok || stats.sharpeCalendar365.sharpe <= 0) {
		reasons.push("sharpe365<=0");
	}
	if (stats.maxDrawdown > 0.25) {
		reasons.push(`dd=${(stats.maxDrawdown * 100).toFixed(2)}%>25%`);
	}
	return { ok: reasons.length === 0, reasons };
};

const CACHE_DIR = resolve(
	process.env.DODASH_INDICATOR_CACHE_DIR ??
		resolve(tmpdir(), "dodash-paper-optimization-indicators"),
);

const INDICATOR_CONFIG_HASH = createHash("sha256")
	.update(JSON.stringify(LIVE_INDICATORS))
	.digest("hex")
	.slice(0, 12);

const cacheKeyFor = (candles: readonly Candle[]): string =>
	createHash("sha256")
		.update(INDICATOR_CONFIG_HASH)
		.update("\n")
		.update(JSON.stringify(candles))
		.digest("hex")
		.slice(0, 16);

const cachePathFor = (
	tf: string,
	product: string,
	candles: readonly Candle[],
): string => resolve(CACHE_DIR, `${tf}--${product}--${cacheKeyFor(candles)}.json`);

const readValidCachedIndicators = async (
	path: string,
	expectedLength: number,
): Promise<PreparedBacktestIndicators | null> => {
	if (!existsSync(path)) return null;
	try {
		const parsed = JSON.parse(
			await readFile(path, "utf8"),
		) as PreparedBacktestIndicators;
		if (
			Array.isArray(parsed?.snapshots) &&
			parsed.snapshots.length === expectedLength
		) {
			return parsed;
		}
	} catch {
		// Corrupted or stale entry: fall through to recompute.
	}
	return null;
};

const prepareOneTask = async (
	tf: string,
	product: string,
	candles: readonly Candle[],
): Promise<PreparedBacktestIndicators> => {
	const path = cachePathFor(tf, product, candles);
	const cached = await readValidCachedIndicators(path, candles.length);
	if (cached !== null) {
		return cached;
	}
	const startedAt = Date.now();
	const res = await prepareBacktestIndicators(candles, LIVE_INDICATORS);
	if (!res.ok) throw new Error(`Indicator prep failed for ${tf} ${product}`);
	await mkdir(CACHE_DIR, { recursive: true });
	await writeFile(path, JSON.stringify(res.value), "utf8");
	console.log(`  prepared ${tf} ${product} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
	return res.value;
};

const runPrepareWorker = (tf: string, product: string): Promise<void> =>
	new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(
			process.execPath,
			["--experimental-strip-types", fileURLToPath(import.meta.url), "--prepare-one", tf, product],
			{ stdio: "inherit" },
		);
		child.on("exit", (code) => {
			if (code === 0) resolvePromise();
			else rejectPromise(new Error(`prepare worker failed (${tf} ${product}) exit=${code}`));
		});
		child.on("error", rejectPromise);
	});

const PREPARE_KEYS = [
	"FIVE_MINUTE",
	"FIFTEEN_MINUTE",
	"ONE_HOUR",
	"OOS_FIFTEEN_MINUTE",
	"OOS_ONE_HOUR",
] as const;

type PrepareKey = (typeof PREPARE_KEYS)[number];

const candlesForPrepareKey = (
	key: PrepareKey,
	datasets: Readonly<Record<string, DatasetPayload>>,
	product: string,
): readonly Candle[] => {
	if (key === "OOS_FIFTEEN_MINUTE" || key === "OOS_ONE_HOUR") {
		const baseTf = key === "OOS_FIFTEEN_MINUTE" ? "FIFTEEN_MINUTE" : "ONE_HOUR";
		const ds = datasets[baseTf]!;
		const bounds = splitIndices(ds.candleCount);
		return ds.products[product]!.slice(bounds.splitIdx - ACTIVE_WARMUP);
	}
	return datasets[key]!.products[product]!;
};

const prepareAllParallel = async (
	datasets: Readonly<Record<string, DatasetPayload>>,
): Promise<Readonly<Record<string, Record<string, PreparedBacktestIndicators>>>> => {
	const tasks: Array<{ readonly tf: PrepareKey; readonly product: string }> = [];
	for (const tf of PREPARE_KEYS) {
		for (const product of PRODUCTS) {
			const candles = candlesForPrepareKey(tf, datasets, product);
			const cached = await readValidCachedIndicators(
				cachePathFor(tf, product, candles),
				candles.length,
			);
			if (cached === null) {
				tasks.push({ tf, product });
			}
		}
	}
	if (tasks.length > 0) {
		const concurrency = Math.max(1, Math.min(cpus().length - 1, tasks.length));
		console.log(`Preparing ${tasks.length} indicator series across ${concurrency} workers...`);
		let cursor = 0;
		const worker = async (): Promise<void> => {
			while (cursor < tasks.length) {
				const task = tasks[cursor]!;
				cursor += 1;
				await runPrepareWorker(task.tf, task.product);
			}
		};
		await Promise.all(Array.from({ length: concurrency }, () => worker()));
	}
	const out: Record<string, Record<string, PreparedBacktestIndicators>> = {};
	for (const tf of PREPARE_KEYS) {
		const map: Record<string, PreparedBacktestIndicators> = {};
		for (const product of PRODUCTS) {
			map[product] = await prepareOneTask(tf, product, candlesForPrepareKey(tf, datasets, product));
		}
		out[tf] = map;
	}
	return out;
};

const main = async (): Promise<void> => {
	const root = dirname(fileURLToPath(import.meta.url));
	const evDir = resolve(
		root,
		"../../../docs/analysis/evidence-paper-optimization-2026-12-15",
	);
	const manifest = JSON.parse(
		await readFile(resolve(evDir, "datasets-manifest.json"), "utf8"),
	) as ManifestFile;

	const args = process.argv.slice(2);
	if (args[0] === "--prepare-one") {
		const key = args[1]! as PrepareKey;
		const product = args[2]!;
		const baseTf =
			key === "OOS_FIFTEEN_MINUTE"
				? "FIFTEEN_MINUTE"
				: key === "OOS_ONE_HOUR"
					? "ONE_HOUR"
					: key;
		const entry = manifest.timeframes[baseTf]!;
		const ds = JSON.parse(await readFile(resolve(evDir, entry.file), "utf8")) as DatasetPayload;
		await prepareOneTask(key, product, candlesForPrepareKey(key, { [baseTf]: ds }, product));
		return;
	}

	const datasets: Record<string, DatasetPayload> = {};
	for (const [tf, entry] of Object.entries(manifest.timeframes)) {
		const raw = await readFile(resolve(evDir, entry.file), "utf8");
		const actualSha = createHash("sha256").update(raw).digest("hex");
		if (actualSha !== entry.sha256) {
			throw new Error(`SHA-256 mismatch on ${entry.file}`);
		}
		datasets[tf] = JSON.parse(raw) as DatasetPayload;
	}

	const preparedByTf = await prepareAllParallel(datasets);
	const leaderByTf: Record<string, Record<number, PaperPolicyIndicators>> = {};

	for (const tf of PREPARE_KEYS) {
		const prepMap = preparedByTf[tf]!;
		const btcCandles = candlesForPrepareKey(tf, datasets, "BTC-USD");
		const btcSnaps = prepMap["BTC-USD"]!.snapshots;
		const leaderMap: Record<number, PaperPolicyIndicators> = {};
		for (let i = 0; i < btcCandles.length; i += 1) {
			const snap = btcSnaps[i];
			if (snap !== null && snap !== undefined) {
				leaderMap[btcCandles[i]!.start] = snap;
			}
		}
		leaderByTf[tf] = leaderMap;
	}

	const armAResults: Array<{
		readonly id: string;
		readonly timeframe: string;
		readonly windows: readonly WindowStats[];
		readonly perProductOos: Readonly<Record<string, {
			readonly pnlUsd: number;
			readonly totalReturn: number;
			readonly closedTrades: number;
			readonly winRate: number;
			readonly profitFactor: number | null;
			readonly feesUsd: number;
		}>>;
		readonly oosGate: { readonly ok: boolean; readonly reasons: readonly string[] } | null;
	}> = [];

	const tf15Bounds = splitIndices(datasets["FIFTEEN_MINUTE"]!.candleCount);
	const tf1hBounds = splitIndices(datasets["ONE_HOUR"]!.candleCount);

	const summarizeSegment = (
		name: string,
		seg: Awaited<ReturnType<typeof runArmASegment>>,
		intervalMs: number,
	): WindowStats =>
		summarizeArmASlice(
			name,
			seg.results,
			seg.slicedProducts,
			seg.anchorLocalIdx,
			seg.endLocalIdx,
			intervalMs,
		);

	const computePerProductStats = (
		seg: Awaited<ReturnType<typeof runArmASegment>>,
	): Readonly<Record<string, {
		readonly pnlUsd: number;
		readonly totalReturn: number;
		readonly closedTrades: number;
		readonly winRate: number;
		readonly profitFactor: number | null;
		readonly feesUsd: number;
	}>> => {
		const anchorAt = seg.results[PRODUCTS[0]]!.equityCurve[seg.anchorLocalIdx]!.at;
		const endAt = seg.results[PRODUCTS[0]]!.equityCurve[seg.endLocalIdx]!.at;
		const out: Record<string, {
			readonly pnlUsd: number;
			readonly totalReturn: number;
			readonly closedTrades: number;
			readonly winRate: number;
			readonly profitFactor: number | null;
			readonly feesUsd: number;
		}> = {};
		for (const p of PRODUCTS) {
			const res = seg.results[p]!;
			const aEq = res.equityCurve[seg.anchorLocalIdx]!.equity;
			const eEq = res.equityCurve[seg.endLocalIdx]!.equity;
			const trades = res.trades.filter(
				(t) => t.fill.executedAt > anchorAt && t.fill.executedAt <= endAt,
			);
			const closed = trades.filter((t) => t.closedQuantity > 0);
			const wins = closed.filter((t) => t.realizedPnl > 0);
			const gp = wins.reduce((s, t) => s + t.realizedPnl, 0);
			const gl = Math.abs(
				closed.filter((t) => t.realizedPnl < 0).reduce((s, t) => s + t.realizedPnl, 0),
			);
			const ret = eEq / aEq - 1;
			out[p] = {
				pnlUsd: SLEEVE_CAPITAL * ret,
				totalReturn: ret,
				closedTrades: closed.length,
				winRate: closed.length === 0 ? 0 : wins.length / closed.length,
				profitFactor: gl === 0 ? null : gp / gl,
				feesUsd: trades.reduce((s, t) => s + t.fill.fee, 0),
			};
		}
		return out;
	};

	for (const spec of ARM_A_SPECS) {
		console.log(`Running Arm A variant ${spec.id}...`);
		const ds = datasets[spec.timeframe]!;
		const prepMap = preparedByTf[spec.timeframe]!;
		const leaderMap = leaderByTf[spec.timeframe]!;
		const windows: WindowStats[] = [];
		let evalSeg: Awaited<ReturnType<typeof runArmASegment>>;

		if (spec.timeframe === "FIVE_MINUTE") {
			evalSeg = await runArmASegment(
				spec,
				ds,
				prepMap,
				leaderMap,
				0,
				ACTIVE_WARMUP,
				ds.candleCount - 1,
			);
			windows.push(summarizeSegment("5M_FULL", evalSeg, ds.intervalMs));
		} else {
			const bounds = spec.timeframe === "FIFTEEN_MINUTE" ? tf15Bounds : tf1hBounds;
			const fullSeg = await runArmASegment(
				spec,
				ds,
				prepMap,
				leaderMap,
				0,
				ACTIVE_WARMUP,
				bounds.endIdx,
			);
			const isSeg = await runArmASegment(
				spec,
				ds,
				prepMap,
				leaderMap,
				0,
				ACTIVE_WARMUP,
				bounds.splitIdx - 1,
			);
			const oosKey = `OOS_${spec.timeframe}` as const;
			const oosSeg = await runArmASegment(
				spec,
				ds,
				preparedByTf[oosKey]!,
				leaderByTf[oosKey]!,
				bounds.splitIdx - ACTIVE_WARMUP,
				bounds.splitIdx,
				bounds.endIdx,
				true,
			);
			windows.push(
				summarizeSegment("FULL", fullSeg, ds.intervalMs),
				summarizeSegment("IS", isSeg, ds.intervalMs),
				summarizeSegment("OOS", oosSeg, ds.intervalMs),
			);
			evalSeg = oosSeg;
		}

		const oosWin = windows.find((w) => w.window === "OOS") ?? null;
		armAResults.push({
			id: spec.id,
			timeframe: spec.timeframe,
			windows,
			perProductOos: computePerProductStats(evalSeg),
			oosGate: oosWin === null ? null : passesOosGate(oosWin),
		});
	}

	// Arm B: P7 Target Exposure (ONE_DAY)
	const ds1d = datasets["ONE_DAY"]!;
	const ds1h = datasets["ONE_HOUR"]!;
	const oneHourFullStart = ds1h.products["BTC-USD"]![tf1hBounds.anchorFull]!.start;
	const oneHourOosStart = ds1h.products["BTC-USD"]![tf1hBounds.splitIdx]!.start;
	const oneHourEnd = ds1h.products["BTC-USD"]![tf1hBounds.endIdx]!.start + ds1h.intervalMs;
	const ds5m = datasets["FIVE_MINUTE"]!;
	const fiveMinStart = ds5m.products["BTC-USD"]![ACTIVE_WARMUP]!.start;
	const fiveMinEnd = ds5m.products["BTC-USD"]!.at(-1)!.start + ds5m.intervalMs;

	const p7SubWindows = [
		{ name: "MATCH_1H_FULL", startAt: oneHourFullStart, endAt: oneHourEnd },
		{ name: "MATCH_1H_OOS", startAt: oneHourOosStart, endAt: oneHourEnd },
		{ name: "MATCH_5M_FULL", startAt: fiveMinStart, endAt: fiveMinEnd },
	];

	console.log("Running Arm B (P7 target-exposure)...");
	const armBResults = [
		runArmBP7("B1_P7_BTC_ETH_HL", ["BTC-USD", "ETH-USD"], ds1d.products, { feeBps: 6, slippageBps: 2 }, p7SubWindows),
		runArmBP7("B2_P7_4PAIRS_HL", PRODUCTS, ds1d.products, { feeBps: 6, slippageBps: 2 }, p7SubWindows),
		runArmBP7("B2_P7_4PAIRS_CONS", PRODUCTS, ds1d.products, { feeBps: 60, slippageBps: 2 }, p7SubWindows),
	];

	// Step 3: Sizing sensitivity on independent OOS segment (fresh $10,000 portfolio + 200-bar warmup)
	console.log("Running Step 3 sizing sensitivity (riskBudgetEquityRatio) on OOS...");
	const sizingRatios = [0.0006, 0.0015, 0.003, 0.005] as const;
	const sizingBaseSpecs = ARM_A_SPECS.filter(
		(s) => s.timeframe === "FIFTEEN_MINUTE" || s.timeframe === "ONE_HOUR",
	);
	const sizingResults: Array<{
		readonly baseId: string;
		readonly timeframe: string;
		readonly ratio: number;
		readonly maxDecisionNotional: number;
		readonly oos: WindowStats;
		readonly oosGate: { readonly ok: boolean; readonly reasons: readonly string[] };
	}> = [];

	for (const base of sizingBaseSpecs) {
		const ds = datasets[base.timeframe]!;
		const bounds = base.timeframe === "FIFTEEN_MINUTE" ? tf15Bounds : tf1hBounds;
		for (const ratio of sizingRatios) {
			const maxDecisionNotional = ratio > 0.0006 ? 5_000 : 2_500;
			const spec: ArmASpec = {
				...base,
				id: `${base.id}_R${Math.round(ratio * 10_000)}`,
				riskBudgetEquityRatio: ratio,
				maxDecisionNotional,
			};
			const oosKey = `OOS_${base.timeframe}` as const;
			const oosSeg = await runArmASegment(
				spec,
				ds,
				preparedByTf[oosKey]!,
				leaderByTf[oosKey]!,
				bounds.splitIdx - ACTIVE_WARMUP,
				bounds.splitIdx,
				bounds.endIdx,
				true,
			);
			const oos = summarizeSegment("OOS", oosSeg, ds.intervalMs);
			sizingResults.push({
				baseId: base.id,
				timeframe: base.timeframe,
				ratio,
				maxDecisionNotional,
				oos,
				oosGate: passesOosGate(oos),
			});
		}
	}

	// Follow-up A1: ATR-adaptive mode OOS evaluation (fresh portfolio per window)
	console.log("Running Follow-up A1 (atrAdaptiveMode: true)...");
	const atrSpecs: readonly ArmASpec[] = [
		{ id: "ATR_5M_DEFAULT", timeframe: "FIVE_MINUTE", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_5M_R30", timeframe: "FIVE_MINUTE", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.003, maxDecisionNotional: 5_000 },
		{ id: "ATR_15M_DEFAULT", timeframe: "FIFTEEN_MINUTE", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_15M_NO_BRK", timeframe: "FIFTEEN_MINUTE", includeBreakout: false, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_15M_R30", timeframe: "FIFTEEN_MINUTE", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.003, maxDecisionNotional: 5_000 },
		{ id: "ATR_1H_DEFAULT", timeframe: "ONE_HOUR", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_1H_NO_BRK", timeframe: "ONE_HOUR", includeBreakout: false, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_1H_SPOT_NO_BRK", timeframe: "ONE_HOUR", includeBreakout: false, allowShort: false, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0006, maxDecisionNotional: 2_500 },
		{ id: "ATR_1H_R15", timeframe: "ONE_HOUR", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.0015, maxDecisionNotional: 5_000 },
		{ id: "ATR_1H_R30", timeframe: "ONE_HOUR", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.003, maxDecisionNotional: 5_000 },
		{ id: "ATR_1H_R50", timeframe: "ONE_HOUR", includeBreakout: true, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.005, maxDecisionNotional: 5_000 },
		{ id: "ATR_1H_NO_BRK_R30", timeframe: "ONE_HOUR", includeBreakout: false, allowShort: true, passiveNextClose: true, disableFiveMinTpCap: false, atrAdaptiveMode: true, riskBudgetEquityRatio: 0.003, maxDecisionNotional: 5_000 },
	];

	const toCompactAtr = (w: WindowStats, gateOk: boolean) => ({
		pnl: w.pnlUsd,
		ret: w.totalReturn,
		closed: w.closedTrades,
		wr: w.winRate,
		pf: w.profitFactor,
		dd: w.maxDrawdown,
		sh365: w.sharpeCalendar365.ok ? w.sharpeCalendar365.sharpe : null,
		avgEntry: w.avgEntryNotionalUsd,
		gate: gateOk,
	});

	const atrResults = [];
	for (const spec of atrSpecs) {
		const ds = datasets[spec.timeframe]!;
		const prepMap = preparedByTf[spec.timeframe]!;
		const leaderMap = leaderByTf[spec.timeframe]!;
		if (spec.timeframe === "FIVE_MINUTE") {
			const fullSeg = await runArmASegment(spec, ds, prepMap, leaderMap, 0, ACTIVE_WARMUP, ds.candleCount - 1);
			const fullWin = summarizeSegment("5M_FULL", fullSeg, ds.intervalMs);
			atrResults.push({
				id: spec.id,
				tf: spec.timeframe,
				ratio: spec.riskBudgetEquityRatio!,
				full: toCompactAtr(fullWin, false),
			});
		} else {
			const bounds = spec.timeframe === "FIFTEEN_MINUTE" ? tf15Bounds : tf1hBounds;
			const oosKey = `OOS_${spec.timeframe}` as const;
			const fullSeg = await runArmASegment(spec, ds, prepMap, leaderMap, 0, ACTIVE_WARMUP, bounds.endIdx);
			const isSeg = await runArmASegment(spec, ds, prepMap, leaderMap, 0, ACTIVE_WARMUP, bounds.splitIdx - 1);
			const oosSeg = await runArmASegment(spec, ds, preparedByTf[oosKey]!, leaderByTf[oosKey]!, bounds.splitIdx - ACTIVE_WARMUP, bounds.splitIdx, bounds.endIdx, true);
			const fullWin = summarizeSegment("FULL", fullSeg, ds.intervalMs);
			const isWin = summarizeSegment("IS", isSeg, ds.intervalMs);
			const oosWin = summarizeSegment("OOS", oosSeg, ds.intervalMs);
			atrResults.push({
				id: spec.id,
				tf: spec.timeframe,
				ratio: spec.riskBudgetEquityRatio!,
				full: toCompactAtr(fullWin, false),
				is: toCompactAtr(isWin, false),
				oos: toCompactAtr(oosWin, passesOosGate(oosWin).ok),
			});
		}
	}

	const generatedAt = new Date().toISOString();
	const summary = {
		generatedAt,
		protocol: "models/paper-optimization-campaign.md",
		datasets: manifest.timeframes,
		splits: {
			FIVE_MINUTE: { activeStart: ACTIVE_WARMUP, totalCandles: ds5m.candleCount },
			FIFTEEN_MINUTE: { ...tf15Bounds, totalCandles: datasets["FIFTEEN_MINUTE"]!.candleCount },
			ONE_HOUR: { ...tf1hBounds, totalCandles: ds1h.candleCount },
		},
		armA: armAResults,
		armB: armBResults,
		sizingSensitivityOos: sizingResults,
	};

	await writeFile(
		resolve(evDir, "summary.json"),
		`${JSON.stringify(summary, null, 2)}\n`,
		"utf8",
	);
	await writeFile(
		resolve(evDir, "atr-adaptive-summary.json"),
		`${JSON.stringify({ generatedAt, results: atrResults }, null, 2)}\n`,
		"utf8",
	);
	console.log("Wrote summary.json and atr-adaptive-summary.json successfully.");
};

main().catch((err) => {
	console.error(err);
	process.exitCode = 1;
});
