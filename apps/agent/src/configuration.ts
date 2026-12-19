import type { ExecutionStyle } from "@dodash/allocator";
import {
  DEFAULT_INDICATOR_CONFIG,
  requiredIndicatorCandles,
  type IndicatorConfig,
} from "@dodash/indicators-prolog";
import { createProductId, err, ok, type ProductId, type Result, type Timeframe } from "@dodash/domain";
import type { PaperBrokerConfig } from "@dodash/paper-execution";
import {
  admitHyperliquidPerpConfiguration,
  assessLiveTradingPolicy,
  FUNDING_TREND_ENTER_THRESHOLD,
  type HyperliquidPerpAdmission,
  LIVE_TRADING_POLICY,
  type LiveTradingAdmission,
  HYPERLIQUID_PERP_POLICY,
  TARGET_EXPOSURE_MIN_ABSOLUTE_CAP,
  TARGET_EXPOSURE_MIN_CANDLES,
  TARGET_EXPOSURE_POLICY,
} from "@dodash/models";
import type { PortfolioRiskLimits, RiskConfig } from "@dodash/risk";
import { perpProductForSignal } from "./hyperliquid-control.js";
import { z } from "zod";

export const STRATEGY_IDS = [
  "rsi-reversion",
  "ema-cross",
  "breakout",
  "funding-trend",
  // Politique d'exposition cible P7 (models/target-exposure.md) : réservée à
  // la variante de sizing TARGET_EXPOSURE, paper uniquement (INV-T5, INV-T6).
  "target-exposure",
] as const;

export type StrategyId = (typeof STRATEGY_IDS)[number];

/**
 * Stratégies actives par défaut. Les stratégies ajoutées après coup
 * (ex. funding-trend, dao #27) sont opt-in : elles n'entrent pas dans le
 * défaut, conformément à leurs invariants d'activation.
 */
const DEFAULT_STRATEGY_IDS: readonly StrategyId[] = [
  "rsi-reversion",
  "ema-cross",
  "breakout",
];

export interface AgentStrategyOptions {
  readonly positionAware?: boolean;
  readonly maxTrendStrength?: number;
  readonly minRelativeVolume?: number;
  readonly exitThreshold?: number;
  readonly atrAdaptiveMode?: boolean;
  readonly riskBudgetEquityRatio?: number;
}

export type AgentSizingPolicy =
  | { readonly type: "NATIVE" }
  | {
      readonly type: "TARGET_SIGNAL_NOTIONAL";
      readonly targetSignalNotional: number;
      readonly confidenceCalibration:
        | "IDENTITY"
        | "POWER_HALF"
        | "POWER_THIRD"
        | "POWER_QUARTER";
    }
  | {
      readonly type: "TARGET_EXPOSURE";
      readonly volTarget: number;
      readonly trendSmaPeriod: number;
      readonly volPeriod: number;
      readonly driftThreshold: number;
      readonly minOrderNotional: number;
      readonly costAwareRebalance?: boolean;
      readonly costMultiple?: number;
      readonly minCostEdgeMultiple?: number;
    };

export interface AgentConfiguration {
  readonly productId: ProductId;
  readonly timeframe: Timeframe;
  readonly strategyIds: readonly StrategyId[];
  readonly strategyOptions?: AgentStrategyOptions;
  readonly executionStyle?: ExecutionStyle;
  readonly passiveExecution?: "IMMEDIATE" | "NEXT_PRIMARY_CLOSE";
  readonly maxSpreadBps?: number;
  readonly intervalSeconds: number;
  readonly maxMarketStalenessMs: number;
  /** |Coinbase quote − decision close| / close, in bps. Default 200. */
  readonly executionPriceMaxDivergenceBps: number;
  readonly candleLimit: number;
  readonly initialCapital: number;
  readonly maxDecisionNotional: number;
  readonly minNetQuantity: number;
  readonly executionMode: "paper" | "live" | "perp";
  readonly sizingPolicy: AgentSizingPolicy;
  readonly indicators: IndicatorConfig;
  readonly risk: RiskConfig;
  readonly broker: PaperBrokerConfig;
}

export type AgentConfigurationError =
  | { readonly code: "INVALID_CONFIGURATION" }
  | { readonly code: "INVALID_PRODUCT_ID" }
  | { readonly code: "INSUFFICIENT_CANDLE_LIMIT" }
  | { readonly code: "MULTI_PRODUCT_LIVE_UNSUPPORTED" }
  | { readonly code: "MULTI_PRODUCT_UNSUPPORTED" };

/**
 * Portefeuille multi-produits (models/multi-product-portfolio.md §7) :
 * borne de taille documentée au modèle — la modifier est un changement de
 * modèle.
 */
export const MAX_AGENT_PRODUCTS = 8;

export interface ProductRiskSlot {
  readonly productId: ProductId;
  readonly risk: RiskConfig;
}

/**
 * Configuration multi-produits validée (N ≥ 1) : champs partagés du
 * portefeuille, budget de risque PAR produit et plafonds consolidés au
 * niveau portefeuille. `executionMode` est `"paper"` ce cycle (INV-P7) :
 * live et perp sont rejetés fail-closed tant que le branchement runtime
 * (§9) et ses admissions par produit n'existent pas.
 */
export interface MultiProductAgentConfiguration {
  readonly executionMode: "paper";
  readonly timeframe: Timeframe;
  readonly strategyIds: readonly StrategyId[];
  readonly strategyOptions?: AgentStrategyOptions;
  readonly executionStyle?: ExecutionStyle;
  readonly passiveExecution?: "IMMEDIATE" | "NEXT_PRIMARY_CLOSE";
  readonly maxSpreadBps?: number;
  readonly intervalSeconds: number;
  readonly maxMarketStalenessMs: number;
  readonly executionPriceMaxDivergenceBps: number;
  readonly candleLimit: number;
  readonly initialCapital: number;
  readonly maxDecisionNotional: number;
  readonly minNetQuantity: number;
  readonly sizingPolicy: AgentSizingPolicy;
  readonly indicators: IndicatorConfig;
  readonly broker: PaperBrokerConfig;
  readonly products: readonly ProductRiskSlot[];
  /**
   * Plafonds consolidés (INV-P1, INV-P2). Requis pour N ≥ 2, absent pour
   * N = 1 : à un seul produit, le budget par produit est le seul
   * garde-fou (INV-P6).
   */
  readonly portfolioRisk?: PortfolioRiskLimits;
}

const indicatorSchema = z
  .object({
    rsiPeriod: z.number().int().positive().default(DEFAULT_INDICATOR_CONFIG.rsiPeriod),
    emaFastPeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.emaFastPeriod),
    emaSlowPeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.emaSlowPeriod),
    atrPeriod: z.number().int().positive().default(DEFAULT_INDICATOR_CONFIG.atrPeriod),
    historicalVolatilityPeriod: z
      .number()
      .int()
      .min(2)
      .default(DEFAULT_INDICATOR_CONFIG.historicalVolatilityPeriod),
    momentumPeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.momentumPeriod),
    returnPeriods: z
      .array(z.number().int().positive())
      .min(1)
      .refine((periods) =>
        periods.every(
          (period, index) => index === 0 || period > (periods[index - 1] ?? 0),
        ),
      )
      .default([...DEFAULT_INDICATOR_CONFIG.returnPeriods]),
    vwapPeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.vwapPeriod),
    relativeVolumePeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.relativeVolumePeriod),
    volumeSpikeThreshold: z
      .number()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.volumeSpikeThreshold),
    volumeTrendPeriod: z
      .number()
      .int()
      .min(2)
      .default(DEFAULT_INDICATOR_CONFIG.volumeTrendPeriod),
    trendStrengthPeriod: z
      .number()
      .int()
      .positive()
      .default(DEFAULT_INDICATOR_CONFIG.trendStrengthPeriod),
    signalEmaFastPeriod: z.number().int().positive().optional(),
    signalEmaSlowPeriod: z.number().int().positive().optional(),
    rsiMode: z.enum(["CUTLER", "WILDER"]).optional(),
    adxWarmupMultiplier: z.number().int().min(2).optional(),
    longSmaPeriod: z.number().int().positive().optional(),
  })
  .refine(
    (value) =>
      value.emaFastPeriod < value.emaSlowPeriod &&
      ((value.signalEmaFastPeriod === undefined &&
        value.signalEmaSlowPeriod === undefined) ||
        (value.signalEmaFastPeriod !== undefined &&
          value.signalEmaSlowPeriod !== undefined &&
          value.signalEmaFastPeriod < value.signalEmaSlowPeriod)),
  )
  .transform(
    (value): IndicatorConfig =>
      Object.freeze({
        rsiPeriod: value.rsiPeriod,
        emaFastPeriod: value.emaFastPeriod,
        emaSlowPeriod: value.emaSlowPeriod,
        atrPeriod: value.atrPeriod,
        historicalVolatilityPeriod: value.historicalVolatilityPeriod,
        momentumPeriod: value.momentumPeriod,
        returnPeriods: Object.freeze([...value.returnPeriods]),
        vwapPeriod: value.vwapPeriod,
        relativeVolumePeriod: value.relativeVolumePeriod,
        volumeSpikeThreshold: value.volumeSpikeThreshold,
        volumeTrendPeriod: value.volumeTrendPeriod,
        trendStrengthPeriod: value.trendStrengthPeriod,
        ...(value.signalEmaFastPeriod === undefined
          ? {}
          : { signalEmaFastPeriod: value.signalEmaFastPeriod }),
        ...(value.signalEmaSlowPeriod === undefined
          ? {}
          : { signalEmaSlowPeriod: value.signalEmaSlowPeriod }),
        ...(value.rsiMode === undefined ? {} : { rsiMode: value.rsiMode }),
        ...(value.adxWarmupMultiplier === undefined
          ? {}
          : { adxWarmupMultiplier: value.adxWarmupMultiplier }),
        ...(value.longSmaPeriod === undefined
          ? {}
          : { longSmaPeriod: value.longSmaPeriod }),
      }),
  );

const RISK_DEFAULTS = {
  maxOrderNotional: 2_000,
  maxPositionNotional: 10_000,
  maxGrossExposure: 20_000,
  maxDailyLoss: 1_000,
  cooldownMs: 60_000,
  stopLossBps: 150,
  takeProfitBps: 300,
};

const riskSchema = z
  .object({
    maxOrderNotional: z.number().positive().default(RISK_DEFAULTS.maxOrderNotional),
    maxPositionNotional: z.number().positive().default(RISK_DEFAULTS.maxPositionNotional),
    maxGrossExposure: z.number().positive().default(RISK_DEFAULTS.maxGrossExposure),
    maxDailyLoss: z.number().positive().default(RISK_DEFAULTS.maxDailyLoss),
    cooldownMs: z.number().int().nonnegative().default(RISK_DEFAULTS.cooldownMs),
    stopLossBps: z.number().positive().max(9_999).default(RISK_DEFAULTS.stopLossBps),
    takeProfitBps: z.number().positive().max(99_999).default(RISK_DEFAULTS.takeProfitBps),
    atrStopLossMultiple: z.number().positive().optional(),
    atrTakeProfitMultiple: z.number().positive().optional(),
  })
  .transform(
    (value): RiskConfig =>
      Object.freeze({
        maxOrderNotional: value.maxOrderNotional,
        maxPositionNotional: value.maxPositionNotional,
        maxGrossExposure: value.maxGrossExposure,
        maxDailyLoss: value.maxDailyLoss,
        cooldownMs: value.cooldownMs,
        stopLossBps: value.stopLossBps,
        takeProfitBps: value.takeProfitBps,
        ...(value.atrStopLossMultiple === undefined
          ? {}
          : { atrStopLossMultiple: value.atrStopLossMultiple }),
        ...(value.atrTakeProfitMultiple === undefined
          ? {}
          : { atrTakeProfitMultiple: value.atrTakeProfitMultiple }),
      }),
  );

const productSlotSchema = z.object({
  // Convention unique pour toute la campagne, jamais par produit.
  passiveExecution: z.never().optional(),
  productId: z.string(),
  risk: riskSchema.default(RISK_DEFAULTS),
});

const portfolioRiskSchema = z.object({
  maxGrossExposure: z.number().positive(),
  maxDailyLoss: z.number().positive(),
});

const brokerSchema = z
  .object({
    feeBps: z.number().nonnegative().max(9_999).default(6),
    slippageBps: z.number().nonnegative().max(9_999).default(2),
    makerFeeBps: z.number().nonnegative().max(9_999).finite().optional(),
  })
  .transform(
    (value): PaperBrokerConfig => ({
      feeBps: value.feeBps,
      slippageBps: value.slippageBps,
      ...(value.makerFeeBps === undefined ? {} : { makerFeeBps: value.makerFeeBps }),
    }),
  );

const strategyOptionsSchema = z
  .object({
    positionAware: z.boolean().optional(),
    maxTrendStrength: z.number().positive().finite().optional(),
    minRelativeVolume: z.number().positive().finite().optional(),
    exitThreshold: z
      .number()
      .nonnegative()
      .lt(FUNDING_TREND_ENTER_THRESHOLD)
      .finite()
      .optional(),
    atrAdaptiveMode: z.boolean().optional(),
    riskBudgetEquityRatio: z.number().positive().lt(1).finite().optional(),
  })
  .transform((value): AgentStrategyOptions =>
    Object.freeze({
      ...(value.positionAware === undefined ? {} : { positionAware: value.positionAware }),
      ...(value.maxTrendStrength === undefined
        ? {}
        : { maxTrendStrength: value.maxTrendStrength }),
      ...(value.minRelativeVolume === undefined
        ? {}
        : { minRelativeVolume: value.minRelativeVolume }),
      ...(value.exitThreshold === undefined ? {} : { exitThreshold: value.exitThreshold }),
      ...(value.atrAdaptiveMode === undefined
        ? {}
        : { atrAdaptiveMode: value.atrAdaptiveMode }),
      ...(value.riskBudgetEquityRatio === undefined
        ? {}
        : { riskBudgetEquityRatio: value.riskBudgetEquityRatio }),
    }),
  );

const sizingPolicySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("NATIVE") }),
  z.object({
    type: z.literal("TARGET_SIGNAL_NOTIONAL"),
    targetSignalNotional: z.number().positive(),
    confidenceCalibration: z
      .enum(["IDENTITY", "POWER_HALF", "POWER_THIRD", "POWER_QUARTER"])
      .default("POWER_THIRD"),
  }),
  // Constantes figées à l'égalité (models/target-exposure.md §4).
  z
    .object({
      type: z.literal("TARGET_EXPOSURE"),
      volTarget: z.literal(TARGET_EXPOSURE_POLICY.volTarget),
      trendSmaPeriod: z.literal(TARGET_EXPOSURE_POLICY.trendSmaPeriod),
      volPeriod: z.literal(TARGET_EXPOSURE_POLICY.volPeriod),
      driftThreshold: z.literal(TARGET_EXPOSURE_POLICY.driftThreshold),
      minOrderNotional: z.literal(TARGET_EXPOSURE_POLICY.minOrderNotional),
      costAwareRebalance: z.boolean().optional(),
      costMultiple: z.number().nonnegative().finite().optional(),
      minCostEdgeMultiple: z.number().nonnegative().finite().optional(),
    })
    .transform((value): AgentSizingPolicy => ({
      type: value.type,
      volTarget: value.volTarget,
      trendSmaPeriod: value.trendSmaPeriod,
      volPeriod: value.volPeriod,
      driftThreshold: value.driftThreshold,
      minOrderNotional: value.minOrderNotional,
      ...(value.costAwareRebalance === undefined
        ? {}
        : { costAwareRebalance: value.costAwareRebalance }),
      ...(value.costMultiple === undefined ? {} : { costMultiple: value.costMultiple }),
      ...(value.minCostEdgeMultiple === undefined
        ? {}
        : { minCostEdgeMultiple: value.minCostEdgeMultiple }),
    })),
]);

/**
 * Admission de la politique P7 (models/target-exposure.md §4–§5, INV-T5
 * amendé 2026-11-15, INV-T6) : paper ou perp uniquement (live spot refusé),
 * ONE_DAY, stratégie `target-exposure` seule et réservée à cette politique,
 * historique ≥ 240 bougies, cooldown nul pour qu'aucune réduction ne soit
 * bloquée (INV-T7) ; plafonds absolus neutralisés (≥ 1e9) exigés en paper,
 * tandis que perp reste borné par l'enveloppe figée HYPERLIQUID_PERP_POLICY.
 */
const targetExposureAdmission = (input: {
  readonly executionMode: string;
  readonly timeframe: string;
  readonly strategyIds: readonly string[];
  readonly candleLimit: number;
  readonly sizingPolicy: AgentSizingPolicy;
  readonly caps: readonly number[];
  readonly cooldowns: readonly number[];
}): AgentConfigurationError | null => {
  const isPolicy = input.sizingPolicy.type === "TARGET_EXPOSURE";
  const usesStrategy = input.strategyIds.includes("target-exposure");
  if (!isPolicy && !usesStrategy) return null;
  if (isPolicy !== usesStrategy) return { code: "INVALID_CONFIGURATION" };
  if (
    (input.executionMode !== "paper" && input.executionMode !== "perp") ||
    input.timeframe !== "ONE_DAY" ||
    new Set(input.strategyIds).size !== 1 ||
    (input.executionMode === "paper" &&
      input.caps.some((cap) => cap < TARGET_EXPOSURE_MIN_ABSOLUTE_CAP)) ||
    input.cooldowns.some((cooldown) => cooldown !== 0)
  ) {
    return { code: "INVALID_CONFIGURATION" };
  }
  if (input.candleLimit < TARGET_EXPOSURE_MIN_CANDLES) {
    return { code: "INSUFFICIENT_CANDLE_LIMIT" };
  }
  return null;
};

const inputSchema = z.object({
  productId: z.string(),
  timeframe: z
    .enum([
      "ONE_MINUTE",
      "FIVE_MINUTE",
      "FIFTEEN_MINUTE",
      "ONE_HOUR",
      "SIX_HOUR",
      "ONE_DAY",
    ])
    .default("ONE_MINUTE"),
  strategyIds: z
    .array(z.enum(STRATEGY_IDS))
    .min(1)
    .max(3)
    .default([...DEFAULT_STRATEGY_IDS]),
  strategyOptions: strategyOptionsSchema.optional(),
  executionStyle: z.enum(["MARKET", "LIMIT_PASSIVE"]).optional(),
  passiveExecution: z.enum(["IMMEDIATE", "NEXT_PRIMARY_CLOSE"]).optional(),
  maxSpreadBps: z.number().nonnegative().finite().optional(),
  intervalSeconds: z.number().int().min(10).max(86_400).default(60),
  maxMarketStalenessMs: z.number().int().positive().default(90_000),
  executionPriceMaxDivergenceBps: z
    .number()
    .positive()
    .max(10_000)
    .default(200),
  candleLimit: z.number().int().min(2).max(350).default(200),
  initialCapital: z.number().positive().default(10_000),
  maxDecisionNotional: z.number().positive().default(2_000),
  minNetQuantity: z.number().nonnegative().default(0.000_001),
  executionMode: z.enum(["paper", "live", "perp"]).default("paper"),
  sizingPolicy: sizingPolicySchema.default({ ...LIVE_TRADING_POLICY.sizingPolicy }),
  indicators: indicatorSchema.default({
    ...DEFAULT_INDICATOR_CONFIG,
    returnPeriods: [...DEFAULT_INDICATOR_CONFIG.returnPeriods],
  }),
  risk: riskSchema.default(RISK_DEFAULTS),
  broker: brokerSchema.default({ feeBps: 6, slippageBps: 2 }),
});

// P0.4 : l’interpréteur applique la politique de signaux en paper avec
// positionAware, hors de la branche dédiée à l’exposition cible.
const compatiblePassiveExecution = (input: Omit<z.output<typeof inputSchema>, "productId">): boolean =>
  input.passiveExecution !== "NEXT_PRIMARY_CLOSE" ||
  (input.executionMode === "paper" &&
    input.executionStyle === "LIMIT_PASSIVE" &&
    input.timeframe === "FIVE_MINUTE" &&
    input.strategyOptions?.positionAware === true &&
    input.sizingPolicy.type !== "TARGET_EXPOSURE" &&
    !input.strategyIds.includes("target-exposure"));

const singleProductInputSchema = inputSchema.refine(compatiblePassiveExecution);

// Schéma multi-produits (models/multi-product-portfolio.md §7, §12 dao #49) :
// les créneaux remplacent le `productId` unique ; les plafonds consolidés
// sont requis ; seul le paper est admis (INV-P7). Le sizing hérite du défaut
// notional du schéma partagé (INV-P9) — identique mono et multi (INV-P6).
const multiProductInputSchema = inputSchema
  .omit({ productId: true, executionMode: true })
  .extend({
    executionMode: z.literal("paper").default("paper"),
    products: z
      .array(productSlotSchema)
      .min(1)
      .max(MAX_AGENT_PRODUCTS),
    portfolioRisk: portfolioRiskSchema.optional(),
  })
  .refine(compatiblePassiveExecution);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Les options de rejeu ne sont pas des champs de l’agent. Ne pas laisser
// Zod effacer silencieusement une politique concurrente avant l’admission.
const hasCompetingPassivePolicy = (input: unknown): boolean =>
  isRecord(input) && input.passiveExecution === "NEXT_PRIMARY_CLOSE" &&
  (input.fundingRates !== undefined || input.paperSignalPolicy !== undefined ||
    (input.protectiveExit !== undefined &&
      (!isRecord(input.protectiveExit) || input.protectiveExit.mode !== "NONE")));

const withPerpPolicyDefaults = (input: unknown): unknown => {
  if (!isRecord(input) || input.executionMode !== "perp") return input;
  const risk = isRecord(input.risk) ? input.risk : {};
  const isTargetExposure =
    (isRecord(input.sizingPolicy) && input.sizingPolicy.type === "TARGET_EXPOSURE") ||
    (Array.isArray(input.strategyIds) && input.strategyIds.includes("target-exposure"));
  return {
    timeframe: HYPERLIQUID_PERP_POLICY.timeframe,
    intervalSeconds: 3_600,
    maxMarketStalenessMs: 90_000,
    candleLimit: isTargetExposure ? TARGET_EXPOSURE_MIN_CANDLES : 200,
    initialCapital: 10_000,
    maxDecisionNotional: HYPERLIQUID_PERP_POLICY.risk.maxOrderNotional,
    minNetQuantity: 0.000_001,
    ...input,
    risk: {
      maxOrderNotional: HYPERLIQUID_PERP_POLICY.risk.maxOrderNotional,
      maxPositionNotional: HYPERLIQUID_PERP_POLICY.risk.maxPositionNotional,
      maxGrossExposure: HYPERLIQUID_PERP_POLICY.risk.maxGrossExposure,
      maxDailyLoss: HYPERLIQUID_PERP_POLICY.risk.maxDailyLoss,
      cooldownMs: 0,
      stopLossBps: 150,
      takeProfitBps: 300,
      ...risk,
    },
  };
};

const withLivePolicyDefaults = (input: unknown): unknown => {
  if (!isRecord(input) || input.executionMode !== "live") return input;
  const risk = isRecord(input.risk) ? input.risk : {};
  const sizingPolicy = isRecord(input.sizingPolicy) ? input.sizingPolicy : {};
  return {
    timeframe: LIVE_TRADING_POLICY.timeframe,
    strategyIds: [...LIVE_TRADING_POLICY.strategyIds],
    intervalSeconds: LIVE_TRADING_POLICY.intervalSeconds,
    maxMarketStalenessMs: LIVE_TRADING_POLICY.maxMarketStalenessMs,
    candleLimit: LIVE_TRADING_POLICY.candleLimit,
    initialCapital: LIVE_TRADING_POLICY.initialCapital,
    maxDecisionNotional: LIVE_TRADING_POLICY.maxDecisionNotional,
    minNetQuantity: LIVE_TRADING_POLICY.minNetQuantity,
    ...input,
    // Preserve nested live defaults while allowing explicit divergences to be
    // surfaced by the admission model rather than silently overwritten.
    sizingPolicy: { ...LIVE_TRADING_POLICY.sizingPolicy, ...sizingPolicy },
    risk: { ...LIVE_TRADING_POLICY.risk, ...risk },
  };
};

const parseSingleAgentConfiguration = (
  input: unknown,
): Result<AgentConfiguration, AgentConfigurationError> => {
  if (hasCompetingPassivePolicy(input)) return err({ code: "INVALID_CONFIGURATION" });
  const defaulted =
    isRecord(input) && input.executionMode === "perp"
      ? withPerpPolicyDefaults(input)
      : withLivePolicyDefaults(input);
  const parsed = singleProductInputSchema.safeParse(defaulted);
  if (!parsed.success) return err({ code: "INVALID_CONFIGURATION" });

  const product = createProductId(parsed.data.productId);
  if (!product.ok) return err({ code: "INVALID_PRODUCT_ID" });

  const targetExposure = targetExposureAdmission({
    ...parsed.data,
    caps: [
      parsed.data.risk.maxOrderNotional,
      parsed.data.risk.maxPositionNotional,
      parsed.data.risk.maxGrossExposure,
    ],
    cooldowns: [parsed.data.risk.cooldownMs],
  });
  if (targetExposure !== null) return err(targetExposure);

  const requiredCandles = Math.max(
    requiredIndicatorCandles(parsed.data.indicators),
    parsed.data.strategyIds.includes("breakout") ? 21 : 0,
  );
  if (parsed.data.candleLimit < requiredCandles) {
    return err({ code: "INSUFFICIENT_CANDLE_LIMIT" });
  }

  const { strategyOptions, executionStyle, passiveExecution, maxSpreadBps, ...baseData } = parsed.data;
  return ok(
    Object.freeze({
      ...baseData,
      productId: product.value,
      strategyIds: Object.freeze([...new Set(baseData.strategyIds)].sort()) as readonly StrategyId[],
      ...(strategyOptions === undefined ? {} : { strategyOptions }),
      ...(executionStyle === undefined ? {} : { executionStyle }),
      ...(passiveExecution === undefined ? {} : { passiveExecution }),
      ...(maxSpreadBps === undefined ? {} : { maxSpreadBps }),
      indicators: Object.freeze({
        ...baseData.indicators,
        returnPeriods: Object.freeze([...baseData.indicators.returnPeriods]),
      }),
      risk: Object.freeze({ ...baseData.risk }),
      broker: Object.freeze({ ...baseData.broker }),
    }),
  );
};

/**
 * Projection legacy stricte (INV-P6) d'une configuration multi-produits
 * à un seul créneau : le résultat du pipeline legacy est, par
 * construction, exactement celui d'aujourd'hui (mêmes clés, mêmes
 * valeurs, mêmes admissions).
 */
const projectedLegacyInput = (
  multi: MultiProductAgentConfiguration,
  slot: ProductRiskSlot,
): unknown => ({
  productId: slot.productId,
  timeframe: multi.timeframe,
  strategyIds: [...multi.strategyIds],
  ...(multi.strategyOptions === undefined ? {} : { strategyOptions: multi.strategyOptions }),
  ...(multi.executionStyle === undefined ? {} : { executionStyle: multi.executionStyle }),
  ...(multi.passiveExecution === undefined ? {} : { passiveExecution: multi.passiveExecution }),
  ...(multi.maxSpreadBps === undefined ? {} : { maxSpreadBps: multi.maxSpreadBps }),
  intervalSeconds: multi.intervalSeconds,
  maxMarketStalenessMs: multi.maxMarketStalenessMs,
  executionPriceMaxDivergenceBps: multi.executionPriceMaxDivergenceBps,
  candleLimit: multi.candleLimit,
  initialCapital: multi.initialCapital,
  maxDecisionNotional: multi.maxDecisionNotional,
  minNetQuantity: multi.minNetQuantity,
  executionMode: "paper",
  sizingPolicy: multi.sizingPolicy,
  indicators: multi.indicators,
  risk: slot.risk,
  broker: multi.broker,
});

export const parseMultiProductAgentConfiguration = (
  input: unknown,
): Result<MultiProductAgentConfiguration, AgentConfigurationError> => {
  if (!isRecord(input) || hasCompetingPassivePolicy(input)) return err({ code: "INVALID_CONFIGURATION" });
  // INV-P7 : extension au-delà du paper interdite tant que le branchement
  // runtime et ses admissions par produit (C4) n'existent pas.
  if (input.executionMode !== undefined && input.executionMode !== "paper") {
    if (input.passiveExecution !== undefined && input.passiveExecution !== "IMMEDIATE") {
      return err({ code: "INVALID_CONFIGURATION" });
    }
    return err({ code: "MULTI_PRODUCT_LIVE_UNSUPPORTED" });
  }
  if (input.productId !== undefined) {
    return err({ code: "INVALID_CONFIGURATION" });
  }
  const parsed = multiProductInputSchema.safeParse(input);
  if (!parsed.success) return err({ code: "INVALID_CONFIGURATION" });

  // Règles N ≥ 2 (INV-P6) : plafonds consolidés requis, `risk` top-level
  // interdit — le budget vit par produit, le plafond au portefeuille.
  if (parsed.data.products.length >= 2) {
    if (parsed.data.portfolioRisk === undefined) {
      return err({ code: "INVALID_CONFIGURATION" });
    }
    if (input.risk !== undefined) {
      return err({ code: "INVALID_CONFIGURATION" });
    }
  }

  const slots: ProductRiskSlot[] = [];
  for (const slot of parsed.data.products) {
    const product = createProductId(slot.productId);
    if (!product.ok) return err({ code: "INVALID_PRODUCT_ID" });
    slots.push(
      Object.freeze({
        productId: product.value,
        risk: Object.freeze({ ...slot.risk }),
      }),
    );
  }
  // INV-P4 : créneaux triés par identifiant ; doublons interdits.
  const sorted = slots.sort((left, right) =>
    left.productId < right.productId
      ? -1
      : left.productId > right.productId
        ? 1
        : 0,
  );
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    if (
      previous !== undefined &&
      current !== undefined &&
      previous.productId === current.productId
    ) {
      return err({ code: "INVALID_CONFIGURATION" });
    }
  }

  const portfolioTargetExposure = targetExposureAdmission({
    ...parsed.data,
    caps: [
      ...sorted.flatMap((slot) => [
        slot.risk.maxOrderNotional,
        slot.risk.maxPositionNotional,
        slot.risk.maxGrossExposure,
      ]),
      // Coupe-circuit consolidé neutralisé (§5.3) : il lit des pertes
      // publiées avec une bougie de retard.
      ...(parsed.data.portfolioRisk === undefined
        ? []
        : [parsed.data.portfolioRisk.maxGrossExposure, parsed.data.portfolioRisk.maxDailyLoss]),
    ],
    cooldowns: sorted.map((slot) => slot.risk.cooldownMs),
  });
  if (portfolioTargetExposure !== null) return err(portfolioTargetExposure);

  const requiredCandles = Math.max(
    requiredIndicatorCandles(parsed.data.indicators),
    parsed.data.strategyIds.includes("breakout") ? 21 : 0,
  );
  if (parsed.data.candleLimit < requiredCandles) {
    return err({ code: "INSUFFICIENT_CANDLE_LIMIT" });
  }

  return ok(
    Object.freeze({
      executionMode: "paper" as const,
      timeframe: parsed.data.timeframe,
      strategyIds: Object.freeze(
        [...new Set(parsed.data.strategyIds)].sort(),
      ) as readonly StrategyId[],
      ...(parsed.data.strategyOptions === undefined
        ? {}
        : { strategyOptions: parsed.data.strategyOptions }),
      ...(parsed.data.executionStyle === undefined
        ? {}
        : { executionStyle: parsed.data.executionStyle }),
      ...(parsed.data.passiveExecution === undefined
        ? {}
        : { passiveExecution: parsed.data.passiveExecution }),
      ...(parsed.data.maxSpreadBps === undefined
        ? {}
        : { maxSpreadBps: parsed.data.maxSpreadBps }),
      intervalSeconds: parsed.data.intervalSeconds,
      maxMarketStalenessMs: parsed.data.maxMarketStalenessMs,
      executionPriceMaxDivergenceBps: parsed.data.executionPriceMaxDivergenceBps,
      candleLimit: parsed.data.candleLimit,
      initialCapital: parsed.data.initialCapital,
      maxDecisionNotional: parsed.data.maxDecisionNotional,
      minNetQuantity: parsed.data.minNetQuantity,
      sizingPolicy: parsed.data.sizingPolicy,
      indicators: Object.freeze({
        ...parsed.data.indicators,
        returnPeriods: Object.freeze([
          ...parsed.data.indicators.returnPeriods,
        ]),
      }),
      broker: Object.freeze({ ...parsed.data.broker }),
      ...(parsed.data.portfolioRisk === undefined
        ? {}
        : {
            portfolioRisk: Object.freeze({
              ...parsed.data.portfolioRisk,
            }),
          }),
      products: Object.freeze(sorted),
    }),
  );
};

export const parseAgentConfiguration = (
  input: unknown,
): Result<AgentConfiguration, AgentConfigurationError> => {
  if (!(isRecord(input) && Array.isArray(input.products))) {
    return parseSingleAgentConfiguration(input);
  }
  const multi = parseMultiProductAgentConfiguration(input);
  if (!multi.ok) return err(multi.error);
  const slot = multi.value.products[0];
  if (multi.value.products.length === 1 && slot !== undefined) {
    return parseSingleAgentConfiguration(projectedLegacyInput(multi.value, slot));
  }
  // Porte runtime fail-closed : l'interpréteur mono-produit ne pilote
  // jamais une configuration multi-produits tant que le branchement
  // (models/multi-product-portfolio.md §9) n'existe pas.
  return err({ code: "MULTI_PRODUCT_UNSUPPORTED" });
};

/**
 * Discriminant d'entrée du branchement runtime (models/
 * multi-product-portfolio.md §9.1) : un enregistrement avec `products[]`
 * d'au moins deux créneaux pilote le portefeuille ; N = 1 suit la voie
 * legacy normalisée (INV-P6), sémantique strictement identique (C2).
 */
export const isMultiProductConfigurationInput = (input: unknown): boolean =>
  isRecord(input) && Array.isArray(input.products) && input.products.length >= 2;

/**
 * Projection runtime d'un créneau (models/multi-product-portfolio.md
 * §9.2) : configuration produit identique à une configuration legacy
 * équivalente, par construction (INV-P6) — mêmes admissions, mêmes
 * décisions (C2).
 */
export const projectProductSlotConfiguration = (
  multi: MultiProductAgentConfiguration,
  productId: ProductId,
): Result<AgentConfiguration, AgentConfigurationError> => {
  const slot = multi.products.find((product) => product.productId === productId);
  if (slot === undefined) return err({ code: "INVALID_CONFIGURATION" });
  return parseSingleAgentConfiguration(projectedLegacyInput(multi, slot));
};

export const admitAgentConfiguration = (
  configuration: AgentConfiguration,
): LiveTradingAdmission =>
  configuration.executionMode === "paper"
    ? { status: "APPROVED" }
    : assessLiveTradingPolicy(configuration);

/**
 * Admission perp au démarrage d'une instance signal (option proxy) :
 * le produit configuré doit être un miroir et l'enveloppe figée exacte.
 */
export const admitHyperliquidPerpAgent = (
  configuration: AgentConfiguration,
): HyperliquidPerpAdmission => {
  if (configuration.executionMode !== "perp") {
    return { status: "REJECTED", reasonCode: "PERP_POLICY_MISMATCH" };
  }
  const perpProduct = perpProductForSignal(configuration.productId);
  if (perpProduct === null) {
    return { status: "REJECTED", reasonCode: "PERP_PRODUCT_NOT_ALLOWED" };
  }
  return admitHyperliquidPerpConfiguration({
    executionMode: "live",
    venue: "HYPERLIQUID",
    productId: perpProduct,
    timeframe: configuration.timeframe,
    maxLeverage: HYPERLIQUID_PERP_POLICY.maxLeverage,
    risk: configuration.risk,
  });
};
