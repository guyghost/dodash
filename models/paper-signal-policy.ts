import type {
	PaperPositionProtection,
	PaperPositionProtectionOptions,
} from "./paper-position-protection.js";
import type { TradingCycleContext } from "./trading-cycle.types.js";

/**
 * Politique pure de signaux, sorties et dimensionnement Paper Trading
 * (models/paper-signal-policy.md).
 *
 * Aucun I/O, aucune horloge implicite, aucune dépendance à `@dodash/domain` :
 * les interfaces structurelles sont compatibles avec `Signal`, `Candle` et
 * `IndicatorSnapshot` pour être partagées à l'identique entre `apps/agent` et
 * `packages/backtest`.
 */

export interface PaperPolicyCandle {
	readonly start: number;
	readonly open: number;
	readonly high: number;
	readonly low: number;
	readonly close: number;
}

export interface PaperPolicyIndicators {
	readonly emaFast: number;
	readonly emaSlow: number;
	readonly rsi: number;
	readonly trendStrength: number;
	readonly atr?: number;
	readonly plusDi?: number;
	readonly minusDi?: number;
}

export interface PaperLeaderIndicators extends PaperPolicyIndicators {
	/** IndicatorSnapshot.candleClosedAt identifie le début de la bougie. */
	readonly candleClosedAt: number;
}

type LeaderCycle = Pick<TradingCycleContext, "cycleId" | "triggeredAt" | "outcome">;

interface PaperLeaderRuntime<T> {
	readonly previousIndicators: T | null;
	readonly lastCycle: LeaderCycle | null;
	readonly machine: {
		readonly value: string;
		readonly context: LeaderCycle &
			Pick<TradingCycleContext, "indicatorsId" | "lastDecisionCandleClosedAt">;
	};
}

/**
 * Un redémarrage peut conserver un snapshot sans son cycle, ou sur une autre
 * granularité. La machine date la décision à la fin de la bougie admise.
 * La comparaison avec la bougie locale intervient ensuite dans leaderForCandle.
 */
export const selectPaperLeaderIndicators = <
	T extends PaperLeaderIndicators & { readonly snapshotId: string },
>(
	leader: PaperLeaderRuntime<T> | undefined,
	timeframeMs: number,
): T | null => {
	if (leader?.machine.value !== "waiting") return null;
	const { previousIndicators: snapshot, lastCycle } = leader;
	const { context } = leader.machine;
	if (
		!snapshot ||
		!lastCycle ||
		!context.cycleId ||
		context.cycleId !== lastCycle.cycleId ||
		context.triggeredAt === null ||
		!Number.isSafeInteger(context.triggeredAt) ||
		context.triggeredAt !== lastCycle.triggeredAt ||
		context.outcome !== lastCycle.outcome ||
		(context.outcome !== "NO_ACTION" &&
			context.outcome !== "RISK_REJECTED" &&
			context.outcome !== "ORDER_REJECTED" &&
			context.outcome !== "ORDER_CONFIRMED") ||
		!context.indicatorsId ||
		context.indicatorsId !== snapshot.snapshotId ||
		!Number.isSafeInteger(timeframeMs) ||
		timeframeMs <= 0 ||
		!Number.isSafeInteger(snapshot.candleClosedAt) ||
		snapshot.candleClosedAt < 0 ||
		snapshot.candleClosedAt + timeframeMs !== context.lastDecisionCandleClosedAt ||
		context.lastDecisionCandleClosedAt > context.triggeredAt
	) {
		return null;
	}
	return Object.freeze({ ...snapshot });
};

const leaderForCandle = (
	productId: string,
	start: number,
	leader: PaperLeaderIndicators | null | undefined,
): PaperLeaderIndicators | null =>
	productId !== "BTC-USD" && leader?.candleClosedAt === start
		? leader
		: null;

export interface PaperPolicySignal {
	readonly strategyId: string;
	readonly productId: string;
	readonly side: "BUY" | "SELL" | "HOLD";
	readonly confidence: number;
	readonly suggestedSize: number;
	readonly reasonCode: string;
}

export interface PaperOrderBookTop {
	readonly bestBid: number;
	readonly bestAsk: number;
	readonly spreadBps: number;
}

export type PaperExitReasonCode =
	| "PAPER_TAKE_PROFIT"
	| "PAPER_TRAILING_STOP"
	| "PAPER_STOP_LOSS"
	| "PAPER_LEADER_REVERSAL";

export interface PaperSignalPolicyConfig {
	readonly fiveMinuteTakeProfitCapBps: number;
	readonly fiveMinuteAtrTakeProfitMultipleCap: number;
	readonly earlyExitBpsOneMinute: number;
	readonly earlyExitBpsMultiMinute: number;
	readonly rsiExitFloorBpsOneMinute: number;
	readonly rsiExitFloorBpsMultiMinute: number;
	readonly postCloseCooldownMsOneMinute: number;
	readonly postCloseCooldownBarsMultiMinute: number;
	readonly trendEmaPeriodOneMinute: number;
	readonly trendEmaPeriodMultiMinute: number;
	readonly trendEmaBufferBpsMultiMinute: number;
	readonly trendEmaSlopeLagBars: number;
	readonly boxStretchMaxAdx: number;
	readonly boxStretchMaxBps: number;
	readonly climaxRsiHighOneMinute: number;
	readonly climaxRsiHighMultiMinute: number;
	readonly climaxRsiLowOneMinute: number;
	readonly climaxRsiLowMultiMinute: number;
	readonly climaxAtrMultOneMinute: number;
	readonly climaxAtrMultMultiMinute: number;
	readonly cascadeMinAdx: number;
	readonly cascadeDiRatio: number;
	readonly cascadeClimaxRsiHigh: number;
	readonly cascadeClimaxRsiLow: number;
	readonly cascadeClimaxAtrMult: number;
	readonly riskBudgetEquityRatio: number;
	readonly minRiskBudgetUsd: number;
	readonly minStopDistancePct: number;
	readonly syntheticPassiveHalfSpreadBps: number;
	readonly atrAdaptiveMode: boolean;
	readonly atrBoxStretchMultiple: number;
	readonly atrEarlyExitMultiple: number;
}

export const DEFAULT_PAPER_SIGNAL_POLICY: PaperSignalPolicyConfig =
	Object.freeze({
		fiveMinuteTakeProfitCapBps: 105,
		fiveMinuteAtrTakeProfitMultipleCap: 2.5,
		earlyExitBpsOneMinute: 25,
		earlyExitBpsMultiMinute: 45,
		rsiExitFloorBpsOneMinute: 5,
		rsiExitFloorBpsMultiMinute: 15,
		postCloseCooldownMsOneMinute: 300_000,
		postCloseCooldownBarsMultiMinute: 3,
		trendEmaPeriodOneMinute: 180,
		trendEmaPeriodMultiMinute: 60,
		trendEmaBufferBpsMultiMinute: 15,
		trendEmaSlopeLagBars: 6,
		boxStretchMaxAdx: 32,
		boxStretchMaxBps: 60,
		climaxRsiHighOneMinute: 68,
		climaxRsiHighMultiMinute: 66,
		climaxRsiLowOneMinute: 32,
		climaxRsiLowMultiMinute: 34,
		climaxAtrMultOneMinute: 2.2,
		climaxAtrMultMultiMinute: 1.95,
		cascadeMinAdx: 36,
		cascadeDiRatio: 1.7,
		cascadeClimaxRsiHigh: 76,
		cascadeClimaxRsiLow: 24,
		cascadeClimaxAtrMult: 2.8,
		riskBudgetEquityRatio: 0.0006,
		minRiskBudgetUsd: 2,
		minStopDistancePct: 0.002,
		syntheticPassiveHalfSpreadBps: 0,
		atrAdaptiveMode: false,
		atrBoxStretchMultiple: 3.2,
		atrEarlyExitMultiple: 1.3,
	});

const FIVE_MINUTE_MS = 300_000;
const ONE_MINUTE_MS = 60_000;

const resolveConfig = (
	overrides?: Partial<PaperSignalPolicyConfig>,
): PaperSignalPolicyConfig =>
	overrides === undefined
		? DEFAULT_PAPER_SIGNAL_POLICY
		: Object.freeze({ ...DEFAULT_PAPER_SIGNAL_POLICY, ...overrides });

/**
 * INV-PSP3 : plafond unique du take-profit 5m partagé entre `allocating`,
 * `submittingOrder` et `reconcilingOrder`.
 */
export const resolveEffectivePaperProtectionRisk = <
	TRisk extends {
		readonly stopLossBps: number;
		readonly takeProfitBps: number;
		readonly atrStopLossMultiple?: number;
		readonly atrTakeProfitMultiple?: number;
	},
>(
	timeframeMs: number,
	risk: TRisk,
	policy?: Partial<PaperSignalPolicyConfig>,
): TRisk => {
	if (timeframeMs !== FIVE_MINUTE_MS) return risk;
	const cfg = resolveConfig(policy);
	return Object.freeze({
		...risk,
		takeProfitBps: Math.min(risk.takeProfitBps, cfg.fiveMinuteTakeProfitCapBps),
		...(risk.atrTakeProfitMultiple === undefined
			? {}
			: {
					atrTakeProfitMultiple: Math.min(
						risk.atrTakeProfitMultiple,
						cfg.fiveMinuteAtrTakeProfitMultipleCap,
					),
				}),
	});
};

/**
 * INV-PSP13 : propage `atrAdaptiveTrailing: true` aux options de protection
 * dès que `policy.atrAdaptiveMode === true`, sauf surcharge explicite.
 */
export const resolveEffectivePaperProtectionOptions = (
	policy?: Partial<PaperSignalPolicyConfig>,
	protectionOptions?: Partial<PaperPositionProtectionOptions>,
): Partial<PaperPositionProtectionOptions> | undefined => {
	const cfg = resolveConfig(policy);
	if (!cfg.atrAdaptiveMode) return protectionOptions;
	if (protectionOptions?.atrAdaptiveTrailing !== undefined) {
		return protectionOptions;
	}
	return Object.freeze({
		...protectionOptions,
		atrAdaptiveTrailing: true,
	});
};

export interface PaperPassiveBookInput {
	readonly fetchedBook: PaperOrderBookTop | null;
	readonly executionMode: string;
	readonly executionStyle?: "MARKET" | "LIMIT_PASSIVE";
	readonly lastClose: number;
	readonly syntheticHalfSpreadBps?: number;
}

/**
 * Résout le carnet L1 en mode paper : conserve un vrai carnet s'il existe,
 * sinon synthétise un carnet centré sur `lastClose` avec un demi-spread
 * configurable (`syntheticHalfSpreadBps`, 0 par défaut pour rétrocompatibilité).
 */
export const resolvePaperPassiveBook = (
	input: PaperPassiveBookInput,
): PaperOrderBookTop | null => {
	if (input.fetchedBook !== null) return input.fetchedBook;
	if (
		input.executionMode !== "paper" ||
		input.executionStyle !== "LIMIT_PASSIVE" ||
		!Number.isFinite(input.lastClose) ||
		input.lastClose <= 0
	) {
		return null;
	}
	const rawHalfSpreadBps =
		input.syntheticHalfSpreadBps ??
		DEFAULT_PAPER_SIGNAL_POLICY.syntheticPassiveHalfSpreadBps;
	const halfSpreadBps =
		Number.isFinite(rawHalfSpreadBps) && rawHalfSpreadBps > 0
			? rawHalfSpreadBps
			: 0;
	const factor = halfSpreadBps / 10_000;
	return Object.freeze({
		bestBid: input.lastClose * (1 - factor),
		bestAsk: input.lastClose * (1 + factor),
		spreadBps: halfSpreadBps * 2,
	});
};

export interface PaperOpenPositionExitInput<
	TSignal extends PaperPolicySignal = PaperPolicySignal,
> {
	readonly productId: string;
	readonly timeframeMs: number;
	readonly positionQuantity: number;
	readonly averagePrice: number;
	readonly enteredAt: number | null;
	readonly lastCandle: PaperPolicyCandle;
	readonly protection: PaperPositionProtection;
	/**
	 * Stop-loss actif à l'ouverture de la bougie courante (avant intégration
	 * du high/low de cette même bougie dans le trailing stop). Évite qu'un
	 * sommet intrabar ne resserre le trailing stop puis déclenche un faux
	 * stop-loss sur la mèche basse de la même bougie.
	 */
	readonly wickStopLossPrice?: number;
	readonly indicators?: PaperPolicyIndicators | null;
	readonly leaderIndicators?: PaperLeaderIndicators | null;
	readonly signals: readonly TSignal[];
	readonly policy?: Partial<PaperSignalPolicyConfig>;
}

export type PaperOpenPositionExitDecision<
	TSignal extends PaperPolicySignal = PaperPolicySignal,
> =
	| {
			readonly kind: "EXIT";
			readonly side: "BUY" | "SELL";
			readonly quantity: number;
			readonly reasonCode: PaperExitReasonCode;
			readonly forceMarketExecution: boolean;
			readonly wickTakeProfitPrice: number | null;
	  }
	| {
			readonly kind: "FILTER_SIGNALS";
			readonly signals: readonly TSignal[];
	  };

/**
 * INV-PSP1 & INV-PSP2 : évalue la sortie d'une position paper ouverte.
 *
 * Symétrie conservatrice mèche SL/TP : sur bougie post-entrée, le stop-loss
 * est déclenché aussi bien sur mèche (`low <= SL` / `high >= SL`) que sur
 * clôture, et prime toujours si SL et TP sont tous deux touchés dans la même
 * bougie.
 */
export const evaluatePaperOpenPositionExit = <
	TSignal extends PaperPolicySignal,
>(
	input: PaperOpenPositionExitInput<TSignal>,
): PaperOpenPositionExitDecision<TSignal> => {
	const cfg = resolveConfig(input.policy);
	const isOneMinute = input.timeframeMs <= ONE_MINUTE_MS;
	const exitAtrVal =
		input.indicators?.atr !== undefined &&
		Number.isFinite(input.indicators.atr) &&
		input.indicators.atr > 0
			? input.indicators.atr
			: 0;
	const baseEarlyExitBps = isOneMinute
		? cfg.earlyExitBpsOneMinute
		: cfg.earlyExitBpsMultiMinute;
	const earlyExitBps =
		!isOneMinute &&
		cfg.atrAdaptiveMode &&
		exitAtrVal > 0 &&
		input.averagePrice > 0
			? Math.max(
					baseEarlyExitBps,
					cfg.atrEarlyExitMultiple * ((exitAtrVal / input.averagePrice) * 10_000),
				)
			: baseEarlyExitBps;
	const rsiExitFloorBps = isOneMinute
		? cfg.rsiExitFloorBpsOneMinute
		: cfg.rsiExitFloorBpsMultiMinute;

	const isLongPosition = input.positionQuantity > 0;
	const absPositionQty = Math.abs(input.positionQuantity);
	const { stopLossPrice, takeProfitPrice } = input.protection;
	const last = input.lastCandle;

	const isPostEntryCandle =
		input.enteredAt !== null &&
		last.start + input.timeframeMs > input.enteredAt;

	const openLeader = isOneMinute
		? null
		: leaderForCandle(input.productId, last.start, input.leaderIndicators);
	const leaderReversalHit =
		openLeader !== null &&
		openLeader.plusDi !== undefined &&
		openLeader.minusDi !== undefined &&
		Number.isFinite(openLeader.plusDi) &&
		Number.isFinite(openLeader.minusDi)
			? isLongPosition
				? openLeader.emaFast < openLeader.emaSlow &&
					openLeader.rsi <= 42 &&
					openLeader.minusDi > openLeader.plusDi * 1.25
				: openLeader.emaFast > openLeader.emaSlow &&
					openLeader.rsi >= 58 &&
					openLeader.plusDi > openLeader.minusDi * 1.25
			: false;

	if (isLongPosition) {
		const wickSl = input.wickStopLossPrice ?? stopLossPrice;
		const hitSlOnClose = last.close <= stopLossPrice;
		const hitSlOnWick = isPostEntryCandle && last.low <= wickSl;
		const hitSl = hitSlOnClose || hitSlOnWick;
		const hitTpOnClose = !hitSl && last.close >= takeProfitPrice;
		const hitTpOnWick =
			!hitSl &&
			!hitTpOnClose &&
			isPostEntryCandle &&
			last.high >= takeProfitPrice;

		if (hitSl || hitTpOnClose || hitTpOnWick || leaderReversalHit) {
			const triggeringSl = hitSlOnClose ? stopLossPrice : wickSl;
			const reasonCode: PaperExitReasonCode = hitSl
				? triggeringSl > input.averagePrice
					? "PAPER_TRAILING_STOP"
					: "PAPER_STOP_LOSS"
				: hitTpOnClose || hitTpOnWick
					? "PAPER_TAKE_PROFIT"
					: "PAPER_LEADER_REVERSAL";
			return Object.freeze({
				kind: "EXIT" as const,
				side: "SELL" as const,
				quantity: absPositionQty,
				reasonCode,
				forceMarketExecution:
					reasonCode === "PAPER_STOP_LOSS" ||
					reasonCode === "PAPER_TRAILING_STOP",
				wickTakeProfitPrice: hitTpOnWick ? takeProfitPrice : null,
			});
		}

		if (
			input.indicators !== undefined &&
			input.indicators !== null &&
			last.close <= input.averagePrice * (1 + earlyExitBps / 10_000) &&
			!(
				input.indicators.rsi >= 75 &&
				last.close > input.averagePrice * (1 + rsiExitFloorBps / 10_000)
			)
		) {
			return Object.freeze({
				kind: "FILTER_SIGNALS" as const,
				signals: Object.freeze(
					input.signals.filter((signal) => signal.side !== "SELL"),
				),
			});
		}

		return Object.freeze({
			kind: "FILTER_SIGNALS" as const,
			signals: Object.freeze([...input.signals]),
		});
	}

	// SHORT position
	const wickSl = input.wickStopLossPrice ?? stopLossPrice;
	const hitSlOnClose = last.close >= stopLossPrice;
	const hitSlOnWick = isPostEntryCandle && last.high >= wickSl;
	const hitSl = hitSlOnClose || hitSlOnWick;
	const hitTpOnClose = !hitSl && last.close <= takeProfitPrice;
	const hitTpOnWick =
		!hitSl &&
		!hitTpOnClose &&
		isPostEntryCandle &&
		last.low <= takeProfitPrice;

	if (hitSl || hitTpOnClose || hitTpOnWick || leaderReversalHit) {
		const triggeringSl = hitSlOnClose ? stopLossPrice : wickSl;
		const reasonCode: PaperExitReasonCode = hitSl
			? triggeringSl < input.averagePrice
				? "PAPER_TRAILING_STOP"
				: "PAPER_STOP_LOSS"
			: hitTpOnClose || hitTpOnWick
				? "PAPER_TAKE_PROFIT"
				: "PAPER_LEADER_REVERSAL";
		return Object.freeze({
			kind: "EXIT" as const,
			side: "BUY" as const,
			quantity: absPositionQty,
			reasonCode,
			forceMarketExecution:
				reasonCode === "PAPER_STOP_LOSS" ||
				reasonCode === "PAPER_TRAILING_STOP",
			wickTakeProfitPrice: hitTpOnWick ? takeProfitPrice : null,
		});
	}

	if (
		input.indicators !== undefined &&
		input.indicators !== null &&
		last.close >= input.averagePrice * (1 - earlyExitBps / 10_000) &&
		!(
			input.indicators.rsi <= 25 &&
			last.close < input.averagePrice * (1 - rsiExitFloorBps / 10_000)
		)
	) {
		return Object.freeze({
			kind: "FILTER_SIGNALS" as const,
			signals: Object.freeze(
				input.signals.filter((signal) => signal.side !== "BUY"),
			),
		});
	}

	return Object.freeze({
		kind: "FILTER_SIGNALS" as const,
		signals: Object.freeze([...input.signals]),
	});
};

export interface PaperEntryFilterInput<
	TSignal extends PaperPolicySignal = PaperPolicySignal,
> {
	readonly productId: string;
	readonly timeframeMs: number;
	readonly triggeredAt: number;
	readonly lastTradeAt: number | null;
	readonly riskCooldownMs: number;
	readonly candles: readonly PaperPolicyCandle[];
	readonly indicators: PaperPolicyIndicators;
	readonly previousIndicators: PaperPolicyIndicators | null;
	readonly leaderIndicators?: PaperLeaderIndicators | null;
	readonly signals: readonly TSignal[];
	readonly policy?: Partial<PaperSignalPolicyConfig>;
}

export interface PaperScaledSignal<
	TSignal extends PaperPolicySignal = PaperPolicySignal,
> {
	readonly signal: TSignal;
	readonly sizeMultiplier: number;
	readonly confidenceOverride?: number;
}

/**
 * Filtre pur des signaux d'entrée en position flat (règles `v8`–`v14`).
 * Retourne les signaux retenus avec leur multiplicateur de taille exact (`1`,
 * `1.15`, `0.65`) sans dépendre de `createSignal`.
 */
export const filterPaperEntrySignals = <TSignal extends PaperPolicySignal>(
	input: PaperEntryFilterInput<TSignal>,
): readonly PaperScaledSignal<TSignal>[] => {
	const cfg = resolveConfig(input.policy);
	const last = input.candles.at(-1);
	if (last === undefined) return Object.freeze([]);

	const isOneMinute = input.timeframeMs <= ONE_MINUTE_MS;
	const postCloseCooldownMs = Math.max(
		input.riskCooldownMs,
		isOneMinute
			? cfg.postCloseCooldownMsOneMinute
			: input.timeframeMs * cfg.postCloseCooldownBarsMultiMinute,
	);
	if (
		input.lastTradeAt !== null &&
		input.triggeredAt - input.lastTradeAt < postCloseCooldownMs
	) {
		return Object.freeze([]);
	}

	const candles = input.candles;
	const ind = input.indicators;
	const atrVal =
		ind.atr !== undefined && Number.isFinite(ind.atr) && ind.atr > 0
			? ind.atr
			: 0;
	const baseClimaxRsiHigh = isOneMinute
		? cfg.climaxRsiHighOneMinute
		: cfg.climaxRsiHighMultiMinute;
	const baseClimaxRsiLow = isOneMinute
		? cfg.climaxRsiLowOneMinute
		: cfg.climaxRsiLowMultiMinute;
	const baseClimaxAtrMult = isOneMinute
		? cfg.climaxAtrMultOneMinute
		: cfg.climaxAtrMultMultiMinute;

	const isStrongBullCascade =
		!isOneMinute &&
		ind.plusDi !== undefined &&
		ind.minusDi !== undefined &&
		ind.trendStrength >= cfg.cascadeMinAdx &&
		ind.plusDi > ind.minusDi * cfg.cascadeDiRatio &&
		ind.emaFast > ind.emaSlow;
	const isStrongBearCascade =
		!isOneMinute &&
		ind.minusDi !== undefined &&
		ind.plusDi !== undefined &&
		ind.trendStrength >= cfg.cascadeMinAdx &&
		ind.minusDi > ind.plusDi * cfg.cascadeDiRatio &&
		ind.emaFast < ind.emaSlow;

	const trendEmaPeriod = isOneMinute
		? cfg.trendEmaPeriodOneMinute
		: cfg.trendEmaPeriodMultiMinute;
	let trendEma: number | null = null;
	let prevTrendEma: number | null = null;
	let lagTrendEma: number | null = null;
	if (candles.length >= trendEmaPeriod) {
		const k = 2 / (trendEmaPeriod + 1);
		const emaSeries = [candles[0]!.close];
		for (let i = 1; i < candles.length; i += 1) {
			emaSeries.push(candles[i]!.close * k + emaSeries[i - 1]! * (1 - k));
		}
		trendEma = emaSeries[emaSeries.length - 1] ?? null;
		prevTrendEma = emaSeries[Math.max(0, emaSeries.length - 2)] ?? null;
		lagTrendEma =
			emaSeries[
				Math.max(0, emaSeries.length - (cfg.trendEmaSlopeLagBars + 1))
			] ?? null;
	}

	const bufferRatio = cfg.trendEmaBufferBpsMultiMinute / 10_000;
	const slopeRefBuy = isStrongBullCascade ? prevTrendEma : lagTrendEma;
	const slopeRefSell = isStrongBearCascade ? prevTrendEma : lagTrendEma;
	const blockByTrendForBuy =
		trendEma !== null &&
		(isOneMinute
			? last.close < trendEma
			: last.close < trendEma * (1 + bufferRatio) ||
				(slopeRefBuy !== null && trendEma < slopeRefBuy));
	const blockByTrendForSell =
		trendEma !== null &&
		(isOneMinute
			? last.close >= trendEma
			: last.close >= trendEma * (1 - bufferRatio) ||
				(slopeRefSell !== null && trendEma > slopeRefSell));

	const effectiveBoxStretchMaxBps =
		!isOneMinute &&
		cfg.atrAdaptiveMode &&
		atrVal > 0 &&
		trendEma !== null &&
		trendEma > 0
			? Math.max(
					cfg.boxStretchMaxBps,
					cfg.atrBoxStretchMultiple * ((atrVal / trendEma) * 10_000),
				)
			: cfg.boxStretchMaxBps;
	const blockedByBoxStretch =
		!isOneMinute &&
		trendEma !== null &&
		trendEma > 0 &&
		ind.trendStrength < cfg.boxStretchMaxAdx &&
		(Math.abs(last.close - trendEma) / trendEma) * 10_000 >
			effectiveBoxStretchMaxBps;

	const leader = leaderForCandle(input.productId, last.start, input.leaderIndicators);
	const btcBearBlock =
		leader !== null && leader.emaFast < leader.emaSlow && leader.rsi < 48;
	const btcBullBlock =
		leader !== null && leader.emaFast > leader.emaSlow && leader.rsi > 52;

	const climaxRsiHigh = isStrongBullCascade
		? cfg.cascadeClimaxRsiHigh
		: baseClimaxRsiHigh;
	const climaxRsiLow = isStrongBearCascade
		? cfg.cascadeClimaxRsiLow
		: baseClimaxRsiLow;
	const climaxAtrBull = isStrongBullCascade
		? cfg.cascadeClimaxAtrMult
		: baseClimaxAtrMult;
	const climaxAtrBear = isStrongBearCascade
		? cfg.cascadeClimaxAtrMult
		: baseClimaxAtrMult;

	const isBearishRegime =
		ind.minusDi !== undefined &&
		ind.plusDi !== undefined &&
		ind.minusDi > ind.plusDi * 1.2 &&
		ind.trendStrength >= 15 &&
		ind.emaFast < ind.emaSlow;
	const isBullishRegime =
		ind.plusDi !== undefined &&
		ind.minusDi !== undefined &&
		ind.plusDi > ind.minusDi * 1.25 &&
		ind.trendStrength >= 20 &&
		ind.emaFast >= ind.emaSlow;

	const hasBullishRsiHook =
		input.previousIndicators !== null &&
		input.previousIndicators.rsi < 30 &&
		ind.rsi > input.previousIndicators.rsi &&
		last.close > last.open;
	const hasBearishRsiHook =
		input.previousIndicators !== null &&
		input.previousIndicators.rsi > 70 &&
		ind.rsi < input.previousIndicators.rsi &&
		last.close < last.open;

	const breakoutHistory =
		!isOneMinute && candles.length >= 21 ? candles.slice(-21, -1) : null;
	const highest20 =
		breakoutHistory !== null
			? Math.max(...breakoutHistory.map((c) => c.high))
			: null;
	const lowest20 =
		breakoutHistory !== null
			? Math.min(...breakoutHistory.map((c) => c.low))
			: null;
	const barRange = last.high - last.low;
	const closePos = barRange > 0 ? (last.close - last.low) / barRange : 0.5;

	const adjusted: PaperScaledSignal<TSignal>[] = [];
	for (const sig of input.signals) {
		if (sig.side === "HOLD") {
			adjusted.push(Object.freeze({ signal: sig, sizeMultiplier: 1 }));
			continue;
		}
		if (
			!isOneMinute &&
			sig.strategyId === "ema-cross" &&
			ind.trendStrength < 22 &&
			input.signals.filter((s) => s.side === sig.side).length === 1
		) {
			continue;
		}
		if (!isOneMinute && sig.strategyId === "breakout") {
			if (ind.trendStrength < 18) continue;
			if (sig.side === "BUY") {
				if (closePos < 0.65) continue;
				if (
					highest20 !== null &&
					atrVal > 0 &&
					last.close < highest20 + atrVal * 0.12
				) {
					continue;
				}
			} else if (sig.side === "SELL") {
				if (closePos > 0.35) continue;
				if (
					lowest20 !== null &&
					atrVal > 0 &&
					last.close > lowest20 - atrVal * 0.12
				) {
					continue;
				}
			}
		}

		const isMomentumSig =
			sig.strategyId === "breakout" || sig.strategyId === "ema-cross";
		if (isMomentumSig && blockedByBoxStretch) {
			continue;
		}

		let multiplier: number | null = 1;
		if (sig.side === "BUY") {
			const inExtendedClimaxBuy =
				isMomentumSig &&
				(ind.rsi > baseClimaxRsiHigh ||
					(atrVal > 0 && last.close > ind.emaSlow + atrVal * baseClimaxAtrMult));
			const isClimaxBuy =
				isMomentumSig &&
				(ind.rsi > climaxRsiHigh ||
					(atrVal > 0 && last.close > ind.emaSlow + atrVal * climaxAtrBull));
			if (
				btcBearBlock ||
				blockByTrendForBuy ||
				isBearishRegime ||
				isClimaxBuy
			) {
				multiplier = null;
			} else if (inExtendedClimaxBuy) {
				multiplier = 1;
			} else if (isBullishRegime) {
				multiplier = 1.15;
			} else if (ind.emaFast < ind.emaSlow) {
				multiplier =
					sig.strategyId === "rsi-reversion" && hasBullishRsiHook
						? 0.65
						: null;
			}
		} else if (sig.side === "SELL") {
			const inExtendedClimaxSell =
				isMomentumSig &&
				(ind.rsi < baseClimaxRsiLow ||
					(atrVal > 0 && last.close < ind.emaSlow - atrVal * baseClimaxAtrMult));
			const isClimaxSell =
				isMomentumSig &&
				(ind.rsi < climaxRsiLow ||
					(atrVal > 0 && last.close < ind.emaSlow - atrVal * climaxAtrBear));
			if (
				btcBullBlock ||
				blockByTrendForSell ||
				isBullishRegime ||
				isClimaxSell
			) {
				multiplier = null;
			} else if (inExtendedClimaxSell) {
				multiplier = 1;
			} else if (isBearishRegime) {
				multiplier = 1.15;
			} else if (ind.emaFast > ind.emaSlow) {
				multiplier =
					sig.strategyId === "rsi-reversion" && hasBearishRsiHook
						? 0.65
						: null;
			}
		}

		if (multiplier === null) continue;
		let confidenceOverride: number | undefined;
		if (cfg.atrAdaptiveMode) {
			if (sig.strategyId === "breakout" && atrVal > 0) {
				const boundary = sig.side === "BUY" ? highest20 : lowest20;
				if (boundary !== null && boundary > 0) {
					const excessAtr = Math.abs(last.close - boundary) / atrVal;
					confidenceOverride = Math.min(
						1,
						Math.max(0.6, 0.6 + 0.4 * Math.min(1, excessAtr)),
					);
				}
			} else if (sig.strategyId === "ema-cross") {
				const adxScore = Math.min(
					1,
					Math.max(0, (ind.trendStrength - 18) / 22),
				);
				const emaSpreadAtr =
					atrVal > 0
						? Math.min(1, Math.abs(ind.emaFast - ind.emaSlow) / atrVal)
						: 0;
				confidenceOverride = Math.min(
					1,
					Math.max(0.6, 0.6 + 0.25 * adxScore + 0.15 * emaSpreadAtr),
				);
			}
		}
		adjusted.push(
			Object.freeze({
				signal: sig,
				sizeMultiplier: multiplier,
				...(confidenceOverride === undefined ? {} : { confidenceOverride }),
			}),
		);
	}

	return Object.freeze(adjusted);
};

export interface PaperRiskBoundsInput {
	readonly allowPaperShort: boolean;
	/** Active le plafonnement d'ouverture par `riskBudgetEquityRatio` même lorsque `allowPaperShort` vaut `false` (défaut : `allowPaperShort`). */
	readonly riskBudgetSizing?: boolean;
	readonly cash: number;
	readonly positionQuantity: number;
	readonly lastClose: number;
	readonly maxDecisionNotional: number;
	readonly atr?: number;
	readonly risk: {
		readonly stopLossBps: number;
		readonly atrStopLossMultiple?: number;
	};
	readonly policy?: Partial<PaperSignalPolicyConfig>;
}

export interface PaperRiskBounds {
	readonly freeCollateral: number;
	readonly effectiveMaxDecisionNotional: number;
}

/**
 * INV-PSP6 / INV-PSP14 : ségrégation du collatéral short (2× notionnel) et
 * plafonnement des nouvelles ouvertures au budget de risque de l'équité marquée.
 */
export const computePaperRiskBasedAllocationBounds = (
	input: PaperRiskBoundsInput,
): PaperRiskBounds => {
	const cfg = resolveConfig(input.policy);
	const markedEquity = input.cash + input.positionQuantity * input.lastClose;
	const freeCollateral =
		input.allowPaperShort && input.positionQuantity < 0
			? Math.max(
					0,
					input.cash - 2 * Math.abs(input.positionQuantity) * input.lastClose,
				)
			: Math.max(0, input.cash);

	const applyRiskBudget = input.riskBudgetSizing ?? input.allowPaperShort;
	if (!applyRiskBudget || input.positionQuantity !== 0) {
		return Object.freeze({
			freeCollateral,
			effectiveMaxDecisionNotional: input.maxDecisionNotional,
		});
	}

	const atrVal = input.atr;
	const useAtr =
		atrVal !== undefined &&
		Number.isFinite(atrVal) &&
		atrVal > 0 &&
		input.risk.atrStopLossMultiple !== undefined;
	const bpsStopPct = input.risk.stopLossBps / 10_000;
	const atrStopPct =
		useAtr && input.lastClose > 0
			? (atrVal * (input.risk.atrStopLossMultiple ?? 1.5)) / input.lastClose
			: 0;
	const stopDistPct = Math.max(bpsStopPct, atrStopPct, cfg.minStopDistancePct);
	const riskBudgetUsd = Math.max(
		cfg.minRiskBudgetUsd,
		markedEquity * cfg.riskBudgetEquityRatio,
	);
	const effectiveMaxDecisionNotional = Math.min(
		input.maxDecisionNotional,
		riskBudgetUsd / stopDistPct,
	);

	return Object.freeze({
		freeCollateral,
		effectiveMaxDecisionNotional,
	});
};

export interface PaperPassiveLimitFillInput {
	readonly orderType: "MARKET" | "LIMIT";
	readonly side: "BUY" | "SELL";
	readonly limitPrice: number | null;
	readonly executionCandle: {
		readonly open: number;
		readonly high: number;
		readonly low: number;
		readonly close: number;
	};
}

export type PaperPassiveLimitFillDecision =
	| { readonly filled: true; readonly fillPrice: number | null }
	| {
			readonly filled: false;
			readonly reason: "LIMIT_NOT_CROSSED" | "INVALID_LIMIT_PRICE";
	  };

/**
 * INV-PSP8 & INV-PSP9 : condition de traversée intrabar pour un ordre
 * `LIMIT_PASSIVE` en simulation. Un ordre `MARKET` est toujours rempli ; un
 * ordre `LIMIT` n'est rempli que si la bougie d'exécution touche `limitPrice`
 * (`low <= limitPrice` pour BUY, `high >= limitPrice` pour SELL).
 */
export const evaluatePaperPassiveLimitFill = (
	input: PaperPassiveLimitFillInput,
): PaperPassiveLimitFillDecision => {
	if (input.orderType === "MARKET") {
		return Object.freeze({ filled: true as const, fillPrice: null });
	}
	if (
		input.limitPrice === null ||
		!Number.isFinite(input.limitPrice) ||
		input.limitPrice <= 0
	) {
		return Object.freeze({
			filled: false as const,
			reason: "INVALID_LIMIT_PRICE" as const,
		});
	}
	const crossed =
		input.side === "BUY"
			? input.executionCandle.low <= input.limitPrice
			: input.executionCandle.high >= input.limitPrice;
	if (!crossed) {
		return Object.freeze({
			filled: false as const,
			reason: "LIMIT_NOT_CROSSED" as const,
		});
	}
	return Object.freeze({
		filled: true as const,
		fillPrice: input.limitPrice,
	});
};
