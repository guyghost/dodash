import type { PaperAbcBook, PaperAbcStep } from "./abc-book.types.js";
import { autonomousJournal } from "./autonomous-replay.js";
import { verifyRelayProof, type MarketRelayProof } from "./relay-replay.js";
import { indicators as abcIndicators } from "./abc-indicators.js";
import { rebuildDepthStep, verifySaleWindows, type DepthStepProof } from "./depth-replay.js";
import { sameDepthValue, settleMarketWindow } from "./depth-settlement.js";
import { allocatePaperAbc, type PaperAbcOmission } from "./paper-abc-economic.js";
import { allocateSignals, type AllocationError } from "@dodash/allocator";
import {
  createOrderIntent,
  createProductId,
  createClientOrderId,
  createSignal,
  err,
  ok,
  validateMarketDataIntegrity,
  type Candle,
  type MarketDataIntegrityError,
  type MarketValidationError,
  type OrderIntent,
  type ProductId,
  type Result,
  type Signal,
} from "@dodash/domain";
import {
  computeIndicators,
  requiredIndicatorCandles,
  FUNDING_AVG_PERIOD,
  type IndicatorConfig,
  type IndicatorError,
  type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
  ABC_PROTOCOL,
  initialStopMarketWindow,
  resolveStopMarketWindow,
  type StopMarketWindowEvent,
  activeProtectivePolicyEquals,
  calibrateConfidence,
  computePaperRiskBasedAllocationBounds,
  createExecutionSchedule,
  evaluatePaperOpenPositionExit,
  evaluatePaperPassiveLimitFill,
  extractBacktestDiagnosticSamples,
  filterPaperEntrySignals,
  resolvePaperBreakoutRegime,
  isCalibratedStrategyId,
  isValidProtectiveExitPolicy,
  isValidRegimeConditionalExitPolicy,
  isValidRegimeConditionalSizingPolicy,
  isValidRegimeFilterPolicy,
  isValidRegimePermissions,
  DEFAULT_REGIME_PERMISSIONS,
  protectiveOrderMachine,
  resolveDailyRiskWindow,
  resolvePaperReplayDailyRisk,
  resolvePaperReplayPriorStop,
  type StopSettlementState,
  type BreakoutDiagnostic,
  type PaperBreakEvenDiagnostic,
  resolvePaperBreakEven,
  type ReplayPriorStopMode,
  type DailyRiskAssessment,
  type PaperValuationMark,
  type ReplayDailyRiskMode,
  type ReplayDailyRiskPhase,
  normalizePaperPositionProtection,
  resolvePaperAbcEconomic,
  resolveEffectivePaperProtectionOptions,
  resolveEffectivePaperProtectionRisk,
  resolvePaperPassiveBook,
  resolvePaperPositionProtection,
  resolveRegimeExitArm,
  resolveRegimePermission,
  resolveRegimeSizingProfile,
  resolveRiskEvaluationTimestamp,
  resolveSpotPermission,
  regimeFilterMachine,
  summarizeBacktestDiagnostics,
  type ActiveProtectiveExitPolicy,
  type DailyRiskWindow,
  type AllocationDiagnosticObservation,
  type BacktestDiagnosticSamples,
  type BacktestDiagnostics,
  type BacktestDiagnosticsError,
  type ExecutionScheduleError,
  type PaperPolicyIndicators,
  type ParityRow,
  type PaperMarketMode,
  type PassiveProtectionMode,
  resolvePassiveProtectionAnchor,
  resolvePaperMarketExecution,
  type ParitySettlement,
  type PortfolioConsolidatedReasonCode,
  type PaperPositionProtection,
  type PaperPositionProtectionOptions,
  type PaperSignalPolicyConfig,
  type ProtectiveExitPolicy,
  type ProtectiveExitResolution,
  type RegimeConditionalSizingPolicy,
  type RegimeFilterPolicy,
  type RegimeKind,
  type RegimePermissions,
  type RiskRejectionReasonCode,
  type SignalDiagnosticObservation,
  type SpotPermissionError,
} from "@dodash/models";
import {
  checkRisk,
  type RiskConfig,
  type RiskError,
  type RiskReasonCode,
} from "@dodash/risk";
import type { StrategyError, StrategyRegistry } from "@dodash/strategies";
import { createActor, type ActorRefFrom } from "xstate";

import { calculateMetrics, type BacktestMetrics, type EquityPoint } from "./metrics.js";

// INV (models/risk-rejection-diagnosis.md) : l'union miroir du modèle et
// RiskReasonCode de @dodash/risk doivent rester alignées — verrou compilation.
type RiskReasonCodesAligned = [RiskReasonCode] extends [RiskRejectionReasonCode]
  ? [RiskRejectionReasonCode] extends [RiskReasonCode]
    ? true
    : never
  : never;
// biome-ignore lint/correctness/noUnusedVariables: verrou de compilation intentionnel, jamais référencé
type RiskReasonCodesLock = RiskReasonCodesAligned extends true ? true : never;
import {
  executePaperOrder,
  type PaperBrokerConfig,
  type PaperBrokerError,
  type PaperExecution,
  type PaperPortfolio,
  type PaperTrade,
} from "./paper-broker.js";
import {
  acceptPassiveOrder,
  passiveEntry,
  settlePassiveOrder,
  type PassiveReplayEntry,
  type PassiveReplayFailure,
  type PendingPassiveOrder,
} from "./passive-replay.js";
import type { PreparedBacktestIndicators } from "./prepared-indicators.js";

export interface BacktestConfig {
  readonly runId: string;
  readonly agentId: string;
  readonly productId: ProductId;
  // INV-I7 (models/market-data-integrity.md) : cadence déclarée de la
  // série de décision — dérivée de `dataset.timeframe` par la couche
  // modélisée (suite.ts) via TIMEFRAME_MILLISECONDS, jamais inférée
  // depuis les données (auto-référence interdite).
  readonly intervalMs: number;
  readonly initialCapital: number;
  readonly maxDecisionNotional: number;
  readonly minNetQuantity: number;
  readonly indicators: IndicatorConfig;
  readonly strategies: StrategyRegistry;
  readonly risk: RiskConfig;
  readonly broker: PaperBrokerConfig;
  readonly protectiveExit?: ProtectiveExitPolicy;
  readonly regimeFilter?: RegimeFilterPolicy;
  // INV-S2 (models/regime-sizing.md) : nécessite regimeFilter. La
  // moitié confidenceCalibration de l'invariant est vérifiée côté suite.
  readonly regimeConditionalSizing?: RegimeConditionalSizingPolicy;
  // INV-P1..P3 (models/strategy-permission.md) : table de permission
  // optionnelle ; absente ⇒ DEFAULT_REGIME_PERMISSIONS (bit-exact V1).
  // Nécessite regimeFilter (la permission n'a de sens que si un régime
  // est observé).
  readonly regimePermissions?: RegimePermissions;
  // Coût de funding (models/funding-rate-strategy.md §6) : série 1:1
  // alignée sur les bougies de décision (rates[i] couvre la bougie i).
  // Absente ⇒ replay bit-identique (INV-F1/F7).
  readonly fundingRates?: readonly number[];
  // Politique paper pure (models/paper-signal-policy.md, INV-PSP5) :
  // parité exacte avec apps/agent/src/interpreter.ts. Absente ⇒ replay
  // bit-identique.
  readonly paperSignalPolicy?: {
    readonly enabled: true;
    readonly allowShort?: boolean;
    /** Active le plafonnement par budget de risque à plat même en long-only (`allowShort: false`). */
    readonly riskBudgetSizing?: boolean;
    readonly executionStyle?: "MARKET" | "LIMIT_PASSIVE";
    /** Sans option, conserver l'exécution historique à la première sous-bougie. */
    readonly passiveExecution?: "NEXT_PRIMARY_CLOSE";
    /** Fenêtre glissante de bougies alignée sur `configuration.candleLimit` du runtime (défaut 200). */
    readonly candleLimit?: number;
    readonly policy?: Partial<PaperSignalPolicyConfig>;
    readonly protectionOptions?: Partial<PaperPositionProtectionOptions>;
    readonly leaderIndicatorsByStart?: Readonly<
      Record<number, PaperPolicyIndicators & { readonly candleClosedAt?: number }>
    >;
  };
}

export interface RegimeGatingSummary {
  readonly policy: RegimeFilterPolicy;
  readonly finalRegime: RegimeKind | null;
  readonly observationsFed: number;
  readonly signalsPassed: number;
  readonly signalsFiltered: number;
  readonly deniedByStrategy: Readonly<Record<string, number>>;
  // INV-P6 (models/strategy-permission.md §10) : compteurs par régime
  // de DÉCISION (grandeur que le gate contrôle). Les décisions warm-up
  // (activeRegime null) ne rentrent dans aucun régime — elles restent
  // dans deniedByStrategy/signalsFiltered. Compteurs purs : aucun
  // effet sur les métriques.
  readonly passedByRegime: Readonly<Record<RegimeKind, number>>;
  readonly deniedByRegime: Readonly<Record<RegimeKind, number>>;
}

// Offline mirror only. The gate can veto a locally approved order, never inject one.
export interface PaperReplayDiagnostic {
  readonly abc?: {
    readonly arm: "A" | "B" | "C";
    readonly configHash: string;
    record(omission: PaperAbcOmission): void;
  };
  readonly marketMode?: PaperMarketMode;
  readonly passiveAnchor?: PassiveProtectionMode;
  readonly breakEvenDiagnostic?: PaperBreakEvenDiagnostic;
  readonly breakoutDiagnostic?: BreakoutDiagnostic;
  readonly priorStopMode?: ReplayPriorStopMode;
  readonly dailyRiskMode?: ReplayDailyRiskMode;
  readonly warmup: number;
  beforeStep(index: number): Promise<void>;
  propose(order: OrderIntent, currentQuantity: number, dailyPnl: number,
    projectedNotional: number): PortfolioConsolidatedReasonCode | null;
  commit(row: Omit<ParityRow, "reservation" | "grossExposure">, indicators: IndicatorSnapshot | null): void;
}

export interface BacktestReplayOptions {
  readonly paperDiagnostic?: PaperReplayDiagnostic;
  readonly executionCandles?: readonly Candle[];
  // Requis dès que `executionCandles` est fourni (rejet fermé
  // INVALID_EXECUTION_CANDLES sinon) — models/market-data-integrity.md.
  readonly executionIntervalMs?: number;
  readonly includeDiagnosticSamples?: boolean;
}

export interface ProtectiveExitExecution extends ProtectiveExitResolution {
  readonly positionId: string;
  readonly quantity: number;
  readonly fillId: string;
  readonly fillPrice: number;
}

export interface BacktestResult {
  readonly runId: string;
  readonly trades: readonly PaperTrade[];
  readonly equityCurve: readonly EquityPoint[];
  readonly metrics: BacktestMetrics;
  readonly finalPortfolio: PaperPortfolio;
  readonly processedCandles: number;
  // Somme signée des coûts de funding appliqués au cash (INV-F7) :
  // positive = payée par les longs. 0 sans entrée funding.
  readonly fundingPaid: number;
  readonly protectiveExits: readonly ProtectiveExitExecution[];
  readonly diagnostics: BacktestDiagnostics;
  readonly diagnosticSamples: BacktestDiagnosticSamples | null;
  readonly regimeGating: RegimeGatingSummary | null;
  readonly passiveExecution?: {
    readonly convention: "NEXT_PRIMARY_CLOSE";
    readonly orders: readonly PassiveReplayEntry[];
  };
}

export type BacktestReplayError =
  | { readonly code: "INVALID_REPLAY_DAILY_RISK" }
  | PassiveReplayFailure
  | { readonly code: "INVALID_BACKTEST_CONFIG" }
  | {
      readonly code: "INVALID_CANDLES";
      readonly cause: MarketValidationError | MarketDataIntegrityError;
    }
  | {
      readonly code: "INVALID_EXECUTION_CANDLES";
      readonly cause:
        | MarketValidationError
        | MarketDataIntegrityError
        | ExecutionScheduleError;
    }
  | { readonly code: "INVALID_PREPARED_INDICATORS" }
  | { readonly code: "INDICATOR_FAILURE"; readonly cause: IndicatorError }
  | { readonly code: "STRATEGY_FAILURE"; readonly cause: StrategyError }
  | { readonly code: "ALLOCATION_FAILURE"; readonly cause: AllocationError }
  | { readonly code: "RISK_FAILURE"; readonly cause: RiskError }
  | {
      readonly code: "SPOT_PERMISSION_FAILURE";
      readonly cause: SpotPermissionError;
    }
  | { readonly code: "BROKER_FAILURE"; readonly cause: PaperBrokerError }
  | { readonly code: "PROTECTIVE_ORDER_FAILURE"; readonly cause: unknown }
  | { readonly code: "REGIME_FILTER_FAILURE" }
  | { readonly code: "REGIME_SIZING_FAILURE" }
  | { readonly code: "DIAGNOSTICS_FAILURE"; readonly cause: BacktestDiagnosticsError };

const validProtectivePolicy = (policy: ProtectiveExitPolicy | undefined): boolean => {
  if (policy === undefined || policy.mode === "NONE") return true;
  if (policy.mode === "REGIME_CONDITIONAL") {
    return isValidRegimeConditionalExitPolicy(policy);
  }
  return isValidProtectiveExitPolicy(policy);
};

const validPassiveExecution = (config: BacktestConfig): boolean => {
  const policy = config.paperSignalPolicy;
  if (policy?.passiveExecution === undefined) return true;
  const { feeBps, makerFeeBps = feeBps, slippageBps } = config.broker;
  const { syntheticPassiveHalfSpreadBps = 0 } = policy.policy ?? {};
  return policy.passiveExecution === "NEXT_PRIMARY_CLOSE" &&
    policy.enabled === true && policy.executionStyle === "LIMIT_PASSIVE" &&
    (config.protectiveExit === undefined || config.protectiveExit.mode === "NONE") &&
    config.fundingRates === undefined &&
    [feeBps, makerFeeBps, slippageBps, syntheticPassiveHalfSpreadBps].every(
      (bps) => Number.isFinite(bps) && bps >= 0 && bps < 10_000,
    );
};

const validConfig = (config: BacktestConfig): boolean =>
  config.runId.trim().length > 0 &&
  config.agentId.trim().length > 0 &&
  Number.isFinite(config.initialCapital) &&
  config.initialCapital > 0 &&
  Number.isFinite(config.maxDecisionNotional) &&
  config.maxDecisionNotional > 0 &&
  Number.isFinite(config.minNetQuantity) &&
  config.minNetQuantity >= 0 &&
  validPassiveExecution(config) &&
  validProtectivePolicy(config.protectiveExit) &&
  (config.protectiveExit?.mode !== "REGIME_CONDITIONAL" ||
    config.regimeFilter !== undefined) &&
  (config.regimeFilter === undefined ||
    isValidRegimeFilterPolicy(config.regimeFilter)) &&
  (config.regimeConditionalSizing === undefined ||
    (isValidRegimeConditionalSizingPolicy(config.regimeConditionalSizing) &&
      config.regimeFilter !== undefined)) &&
  !(
    config.paperSignalPolicy?.allowShort === true &&
    config.protectiveExit !== undefined &&
    config.protectiveExit.mode !== "NONE"
  ) &&
  (config.paperSignalPolicy?.candleLimit === undefined ||
    (Number.isSafeInteger(config.paperSignalPolicy.candleLimit) &&
      config.paperSignalPolicy.candleLimit > 0)) &&
  (config.regimePermissions === undefined ||
    (isValidRegimePermissions(config.regimePermissions) &&
      config.regimeFilter !== undefined)) &&
  (config.fundingRates === undefined ||
    (Array.isArray(config.fundingRates) &&
      config.fundingRates.every((rate) => Number.isFinite(rate))));

const validPreparedIndicators = (
  prepared: PreparedBacktestIndicators,
  candles: readonly Candle[],
  config: IndicatorConfig,
  warmup: number,
): boolean =>
  prepared.config.rsiPeriod === config.rsiPeriod &&
  prepared.config.emaFastPeriod === config.emaFastPeriod &&
  prepared.config.emaSlowPeriod === config.emaSlowPeriod &&
  prepared.config.atrPeriod === config.atrPeriod &&
  prepared.config.historicalVolatilityPeriod ===
    config.historicalVolatilityPeriod &&
  prepared.config.momentumPeriod === config.momentumPeriod &&
  prepared.config.returnPeriods.length === config.returnPeriods.length &&
  prepared.config.returnPeriods.every(
    (period, index) => period === config.returnPeriods[index],
  ) &&
  prepared.config.vwapPeriod === config.vwapPeriod &&
  prepared.config.relativeVolumePeriod === config.relativeVolumePeriod &&
  prepared.config.volumeSpikeThreshold === config.volumeSpikeThreshold &&
  prepared.config.volumeTrendPeriod === config.volumeTrendPeriod &&
  prepared.config.trendStrengthPeriod === config.trendStrengthPeriod &&
  // INV-E1 (models/ema-signal-decoupling.md, correction review 1) : les
  // champs optionnels font partie de la comparaison — un prepared E0 ne
  // peut jamais alimenter un replay E1 (et réciproquement) sans rejet.
  prepared.config.signalEmaFastPeriod === config.signalEmaFastPeriod &&
  prepared.config.signalEmaSlowPeriod === config.signalEmaSlowPeriod &&
  prepared.config.rsiMode === config.rsiMode &&
  prepared.config.adxWarmupMultiplier === config.adxWarmupMultiplier &&
  prepared.config.longSmaPeriod === config.longSmaPeriod &&
  prepared.snapshots.length === candles.length &&
  prepared.snapshots.every((snapshot, index) =>
    index < warmup - 1
      ? snapshot === null
      : snapshot !== null && snapshot.candleClosedAt === candles[index]?.start,
  );

// Réutilisé par le replay multi-produits (models/multi-product-portfolio.md
// §8) : plafonnement cash/position identique au replay mono-produit.
export const capSpotOrder = (
  order: OrderIntent,
  portfolio: PaperPortfolio,
  marketPrice: number,
  broker: PaperBrokerConfig,
  minNetQuantity: number,
): OrderIntent | null => {
  const direction = order.side === "BUY" ? 1 : -1;
  const executionPrice =
    marketPrice * (1 + direction * (broker.slippageBps / 10_000));
  const feeRate = broker.feeBps / 10_000;
  const availableQuantity =
    order.side === "BUY"
      ? portfolio.cash / (executionPrice * (1 + feeRate))
      : Math.max(0, portfolio.positionQuantity);
  const quantity = Math.min(order.quantity, availableQuantity);
  if (!Number.isFinite(quantity) || quantity <= minNetQuantity) return null;
  return quantity === order.quantity
    ? order
    : Object.freeze({ ...order, quantity });
};

/** Durable A0 pocket. The rolling candle window belongs to the shared market input.
 * A pending intent plus this close's protection fully determines its passive machine. */
export interface PaperAbcProductState {
  readonly version: 1;
  readonly runId: string;
  readonly productId: ProductId;
  readonly arm: "A" | "B" | "C";
  readonly configHash: string;
  readonly closeAt: number;
  readonly revision: number;
  readonly portfolio: PaperPortfolio;
  readonly previousIndicators: IndicatorSnapshot;
  readonly lastTradeAt: number | null;
  readonly realizedPnl: number;
  readonly fees: number;
  readonly dailyRiskWindow: DailyRiskWindow;
  readonly lastDailyPnl: number;
  readonly previousMark: PaperValuationMark;
  readonly pending: OrderIntent | null;
  readonly protection: PaperPositionProtection | null;
  readonly enteredAt: number | null;
}

type ProductStep = {
  readonly previous: PaperAbcProductState | null;
  readonly seed: IndicatorSnapshot;
  readonly indicators: IndicatorSnapshot;
};

function coherentPocket(state: PaperAbcProductState, config: Pick<BacktestConfig, "runId" | "productId" | "intervalMs">,
  abc: Pick<NonNullable<PaperReplayDiagnostic["abc"]>, "arm" | "configHash">, prior: Candle, verifiedSale: PaperAbcProductState | null): boolean {
  const { portfolio, closeAt, previousMark, lastTradeAt, enteredAt, protection, dailyRiskWindow } = state;
  if (state.version !== 1 || state.runId !== config.runId || state.productId !== config.productId ||
      state.arm !== abc.arm || state.configHash !== abc.configHash ||
      !Number.isSafeInteger(state.revision + 1) || state.revision < 1 ||
      closeAt !== prior.start + config.intervalMs || previousMark?.price !== prior.close ||
      previousMark.candleClosedAt !== closeAt || state.pending === undefined ||
      !dailyRiskWindow || !portfolio || portfolio.cash < 0 || state.fees < 0 ||
      ![state.fees, state.realizedPnl, state.lastDailyPnl, portfolio.cash,
        portfolio.positionQuantity, portfolio.averagePrice].every(Number.isFinite) ||
      (lastTradeAt !== null && (!Number.isSafeInteger(lastTradeAt) || lastTradeAt < 0 ||
        (lastTradeAt > closeAt + 1 && state !== verifiedSale)))) {
    return false;
  }
  if (portfolio.positionQuantity === 0) {
    return portfolio.averagePrice === 0 && enteredAt === null && protection === null;
  }
  return lastTradeAt !== null && enteredAt !== null && Number.isSafeInteger(enteredAt) &&
    enteredAt <= lastTradeAt && normalizePaperPositionProtection(protection) !== null &&
    protection?.side === (portfolio.positionQuantity > 0 ? "LONG" : "SHORT") &&
    protection.averagePrice === portfolio.averagePrice && protection.enteredAt === enteredAt;
}

/** Advance exactly the last close. Seed once with 200 warmup candles plus the
 * decision candle, then supply the last 200 candles including the new close. */
export async function stepPaperAbcProduct(
  previous: PaperAbcProductState | null,
  candles: readonly Candle[],
  config: BacktestConfig,
  indicators: IndicatorSnapshot,
  diagnostic: PaperReplayDiagnostic,
  initialPrevious?: IndicatorSnapshot,
): Promise<Result<PaperAbcProductState, BacktestReplayError>> {
  return advanceProduct(null, previous, candles, config, indicators, diagnostic, initialPrevious);
}

// P2.1z: only a journal started from zero gets the privileged product step.
// Its closures bind each call to the sold pocket and the next verified Tau window.
export function createAutonomousReplay() {
  return autonomousJournal(stepPaperAbcProduct, (pocket, ...args) =>
    advanceProduct(pocket, pocket, ...args));
}

async function bookDigest(encoded: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export type MarketWindowProof = Readonly<{
  events: readonly StopMarketWindowEvent[];
  step12: Readonly<{
    book: PaperAbcBook;
    decisions: readonly ParityRow[];
    operations: readonly unknown[];
    omissions: readonly PaperAbcOmission[];
  }>;
}>;

function coherentNativeBook(previous: PaperAbcBook, decisions: readonly ParityRow[]) {
  const { products, intervalMs, warmup } = ABC_PROTOCOL;
  for (const [rank, id] of products.entries()) {
    const product = createProductId(id), p = previous.pockets[id], history = previous.candles[id];
    const row = decisions[rank];
    if (!product.ok || !p || p.revision !== previous.revision || p.closeAt !== previous.closeAt ||
        !history || history.length !== warmup || !validateMarketDataIntegrity(history, intervalMs, null).ok ||
        !coherentPocket(p, { runId: `parity:${id}`, productId: product.value, intervalMs }, previous, history.at(-1)!, null) ||
        !row || row.productId !== id || row.closeAt !== p.closeAt || row.lastTradeAt !== p.lastTradeAt ||
        row.cash !== p.portfolio.cash || row.positionQuantity !== p.portfolio.positionQuantity ||
        row.averagePrice !== p.portfolio.averagePrice || !sameDepthValue(row.protection, p.protection)) return false;
  }
  return true;
}

// P2.1u: the caller reconstructs the entire trace, not just its published hash.
// Check the original with no sale exception *before* any settlement can erase
// invalid protection, trade time, or entry identity. Only then derive sold steps.
export async function prepareMarketWindowSales(input: PaperAbcStep, proof: MarketWindowProof) {
  const request = structuredClone(input), evidence = structuredClone(proof);
  const { previous, arm } = request, { events, step12 } = evidence;
  const { products } = ABC_PROTOCOL;
  if (arm !== "C" || previous?.arm !== "C" || previous.revision !== 12 ||
      previous.configHash !== ABC_PROTOCOL.arms.C.configHash || Object.keys(evidence).length !== 2 ||
      !Array.isArray(events) || events.length > 389 || events.at(-1)?.type !== "SETTLED" ||
      Object.keys(step12).length !== 4 || !Array.isArray(step12.decisions) ||
      step12.decisions.length !== products.length || !Array.isArray(step12.operations) ||
      !Array.isArray(step12.omissions) || !sameDepthValue(evidence, JSON.parse(JSON.stringify(evidence)))) return null;
  const published = events.find(e => e.type === "PUBLISHED");
  if (!published || !sameDepthValue(previous, step12.book) || !sameDepthValue(previous, published.book) ||
      published.hash !== await bookDigest(JSON.stringify(step12))) return null;
  if (!coherentNativeBook(previous, step12.decisions)) return null;
  const { book, fills } = await settleMarketWindow(events.slice(0, -1));
  const settled = events.at(-1)!;
  if (!fills.length || settled.type !== "SETTLED" || !sameDepthValue(settled.fills, fills) ||
      settled.hash !== await bookDigest(JSON.stringify(book))) return null;
  const state = events.reduce(resolveStopMarketWindow, initialStopMarketWindow());
  if (state.status !== "waiting" || state.bookHash !== published.hash || state.settledHash !== settled.hash ||
      state.closeAt !== previous.closeAt || !sameDepthValue(state.fills, fills)) return null;
  const sold = new Set(fills.map(f => f.productId));
  if (sold.size !== fills.length) return null;
  return bindDepthSteps(await verifySaleWindows(request, book, sold));
}

// P2.1v: validate the native publications independently of the corrected book.
// A late settlement follows the published market context into the next step;
// it must never be applied to the candidate whose close it missed.
export async function prepareMarketRelaySales(input: PaperAbcStep, proof: MarketRelayProof) {
  const request = structuredClone(input);
  const checked = await verifyRelayProof(request, structuredClone(proof), bookDigest);
  if (!checked) return null;
  const { book, start, prior, id } = checked;
  for (const step of [start, prior]) {
    if (step && !coherentNativeBook(step.book as PaperAbcBook, step.decisions as readonly ParityRow[])) return null;
  }
  const bound = bindDepthSteps(await verifySaleWindows(request, book, new Set([id])));
  return bound && { ...bound, prior: prior && structuredClone({ parent: start.book as PaperAbcBook, step: prior }) };
}

// P2.1t: do not expose advanceProduct or an option to trust a corrected pocket.
// Each sale gets a private, single-use capability for this precise market window.
export async function prepareDepthSales(input: PaperAbcStep, proof: DepthStepProof) {
  return bindDepthSteps(await rebuildDepthStep(input, proof));
}

function bindDepthSteps(verified: Awaited<ReturnType<typeof rebuildDepthStep>>) {
  if (!verified) return null;
  const steps = new Map<string, typeof stepPaperAbcProduct>();
  for (const [id, { candles, snapshot }] of verified.windows) {
    const pocket = verified.input.previous.pockets[id]!;
    let used = false;
    steps.set(id, async (previous, window, config, indicators, diagnostic, seed) => {
      if (used) return err({ code: "INVALID_BACKTEST_CONFIG" });
      used = true;
      if (seed !== undefined || config.intervalMs !== 300_000 || config.productId !== id ||
          config.runId !== pocket.runId || !sameDepthValue(config.indicators, abcIndicators) ||
          !sameDepthValue(previous, pocket) || !sameDepthValue(window, candles) ||
          !sameDepthValue(indicators, snapshot)) return err({ code: "INVALID_BACKTEST_CONFIG" });
      return advanceProduct(pocket, pocket, candles, config, snapshot, diagnostic);
    });
  }
  // The returned input cannot mutate anything captured by the closures.
  return { input: structuredClone(verified.input), steps };
}

// P2.1r: SHA-256(JSON.stringify([complete book 16, complete P2.1q terminal state])).
// XRP and shallow share a book. Only the decision with a passed risk check is pinned.
const settledSales = new Set([
  "5744e1e1c094f1bb5959fa0ab383c7b4bad870aa93376a69d1de1cbcb5bec2f4", // ETH
  "4d7b3f81fd00612fa7b81a0554beacb87e7f04b9cbea3f0dc1c24f5b2eab9b28", // XRP
  "832392fd06127ec36fd5537a5ef856df8bf7ed81e5cb47499349b508b75da9bc", // both
]);
export async function prepareSettledSales(encoded: string) {
  if (typeof encoded !== "string" || !settledSales.has(await bookDigest(encoded))) return null;
  const [book, state]: [{ pockets: Record<string, PaperAbcProductState>; candles: Record<string, Candle[]> }, StopSettlementState] = JSON.parse(encoded);
  if (state.status !== "ended" || state.code !== "ENDED" || !state.risk?.under) return null;
  const steps = new Map<string, typeof stepPaperAbcProduct>();
  for (const { productId, executedAt } of state.fills) {
    const pocket = book.pockets[productId];
    const delay = productId === "ETH-USD" ? 30 : productId === "XRP-USD" ? 40 : null;
    if (!pocket || !delay || pocket.productId !== productId || pocket.arm !== "C" || pocket.revision !== 16 ||
        pocket.closeAt !== Date.UTC(2026, 11, 23, 12, 20) || pocket.lastTradeAt !== executedAt ||
        executedAt !== pocket.closeAt + delay || pocket.portfolio.positionQuantity !== 0 ||
        pocket.pending !== null || pocket.protection !== null || pocket.enteredAt !== null) return null;
    steps.set(productId, oneFlatStep(pocket, book.candles[productId]!));
  }
  return steps;
}

// P2.1n: issue a single-use step only for the complete corrected book. Bind
// the pocket to authenticated bytes, never to an object held by the caller.
export async function prepareReconciledSol(encoded: string): Promise<typeof stepPaperAbcProduct | null> {
  if (typeof encoded !== "string") return null;
  const hash = await bookDigest(encoded);
  if (hash !== "2b8d216e16652219fb76147063f56f0bffe7d08d652e80b2d3fc77b11bf5c95c") return null;
  const book = JSON.parse(encoded);
  const sol: PaperAbcProductState = book.pockets["SOL-USD"];
  const history: Candle[] = book.candles["SOL-USD"];
  if (sol.arm !== "C" || sol.revision !== 13 || sol.productId !== "SOL-USD" ||
      sol.closeAt !== Date.UTC(2026, 11, 23, 12, 5) || sol.lastTradeAt !== sol.closeAt + 30) return null;
  return oneFlatStep(sol, history);
}

function oneFlatStep(pocket: PaperAbcProductState, history: readonly Candle[]): typeof stepPaperAbcProduct {
  const prior = history.at(-1)!;
  let used = false;
  return async (previous, candles, config, indicators, diagnostic, initialPrevious) => {
    if (used) return err({ code: "INVALID_BACKTEST_CONFIG" });
    used = true;
    const window = structuredClone(candles);
    const bar = window.at(-1);
    if (JSON.stringify(previous) !== JSON.stringify(pocket) || config.intervalMs !== 300_000 ||
        JSON.stringify(window.slice(0, -1)) !== JSON.stringify(history.slice(1)) ||
        !bar || bar.start !== pocket.closeAt || bar.volume !== prior.volume ||
        ![bar.open, bar.high, bar.low, bar.close].every(value => value === prior.close)) {
      return err({ code: "INVALID_BACKTEST_CONFIG" });
    }
    return advanceProduct(pocket, pocket, window, config, indicators, diagnostic, initialPrevious);
  };
}

async function advanceProduct(verifiedSale: PaperAbcProductState | null,
  ...[previous, candles, config, indicators, diagnostic, initialPrevious]: Parameters<typeof stepPaperAbcProduct>
): Promise<Result<PaperAbcProductState, BacktestReplayError>> {
  const current = candles.at(-1);
  const prior = candles.at(-2);
  const seed = previous === null ? initialPrevious : previous?.previousIndicators;
  const abc = diagnostic.abc;
  if (!abc || !current || !prior || !seed || !indicators ||
      candles.length !== diagnostic.warmup + (previous === null ? 1 : 0) ||
      indicators.candleClosedAt !== current.start ||
      // A priority reduction skips evaluation, so its last snapshot is one bar older.
      (seed.candleClosedAt !== prior.start &&
        (previous === null || seed.candleClosedAt !== prior.start - config.intervalMs)) ||
      (previous !== null && (initialPrevious !== undefined || !coherentPocket(previous, config, abc, prior, verifiedSale)))) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }
  return replay(candles, config, undefined, { paperDiagnostic: diagnostic }, { previous, seed, indicators });
}

export const replayBacktest = (
  candles: readonly Candle[],
  config: BacktestConfig,
  preparedIndicators?: PreparedBacktestIndicators,
  options?: BacktestReplayOptions,
): Promise<Result<BacktestResult, BacktestReplayError>> =>
  replay(candles, config, preparedIndicators, options);

function replay(candles: readonly Candle[], config: BacktestConfig, prepared: PreparedBacktestIndicators | undefined,
  options: BacktestReplayOptions | undefined): Promise<Result<BacktestResult, BacktestReplayError>>;
function replay(candles: readonly Candle[], config: BacktestConfig, prepared: undefined,
  options: BacktestReplayOptions, step: ProductStep): Promise<Result<PaperAbcProductState, BacktestReplayError>>;
async function replay(
  candles: readonly Candle[],
  config: BacktestConfig,
  preparedIndicators: PreparedBacktestIndicators | undefined,
  options: BacktestReplayOptions | undefined,
  step?: ProductStep,
): Promise<Result<BacktestResult | PaperAbcProductState, BacktestReplayError>> {
  if (!validConfig(config)) return err({ code: "INVALID_BACKTEST_CONFIG" });
  // INV-I7 (models/market-data-integrity.md) : même cœur de validation
  // que le live — structure, continuité, monotonie (ticker null licite
  // au rejeu uniquement).
  const integrity = validateMarketDataIntegrity(
    candles,
    config.intervalMs,
    null,
  );
  if (!integrity.ok) {
    return err({ code: "INVALID_CANDLES", cause: integrity.error });
  }
  const validated = integrity;
  let validatedExecution:
    | Result<readonly Candle[], MarketDataIntegrityError>
    | undefined;
  if (options?.executionCandles !== undefined) {
    validatedExecution =
      options.executionIntervalMs === undefined
        ? err({ code: "INVALID_INTERVAL" })
        : validateMarketDataIntegrity(
            options.executionCandles,
            options.executionIntervalMs,
            null,
          );
  }
  if (validatedExecution !== undefined && !validatedExecution.ok) {
    return err({
      code: "INVALID_EXECUTION_CANDLES",
      cause: validatedExecution.error,
    });
  }
  const executionSchedule = createExecutionSchedule(
    step ? validated.value.slice(-1) : validated.value,
    validatedExecution?.value,
  );
  if (!executionSchedule.ok) {
    return err({
      code: "INVALID_EXECUTION_CANDLES",
      cause: executionSchedule.error,
    });
  }
  // INV-F2 : longueur 1:1 exigée entre la série de funding et les
  // bougies de décision (la finitude est vérifiée dans validConfig).
  if (
    config.fundingRates !== undefined &&
    config.fundingRates.length !== validated.value.length
  ) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }

  const diagnostic = options?.paperDiagnostic;
  const marketMode = diagnostic?.marketMode === undefined ? "NEXT_OPEN" : diagnostic.marketMode;
  const passiveAnchor = diagnostic?.passiveAnchor === undefined ? "FILL_PRICE" : diagnostic.passiveAnchor;
  const dailyMode = diagnostic?.dailyRiskMode === undefined ? "CURRENT_CLOSE" : diagnostic.dailyRiskMode;
  const priorStopMode = diagnostic?.priorStopMode === undefined ? "EVALUATE_ALWAYS" : diagnostic.priorStopMode;
  const abc = diagnostic?.abc;
  const economic = abc === undefined ? undefined : resolvePaperAbcEconomic(abc?.arm, abc?.configHash);
  if (economic === "INVALID" || (abc !== undefined && (
    priorStopMode !== "STOP_FIRST" || diagnostic?.breakEvenDiagnostic || diagnostic?.breakoutDiagnostic ||
    config.paperSignalPolicy?.policy !== undefined || config.paperSignalPolicy?.protectionOptions !== undefined ||
    typeof abc.record !== "function"
  ))) return err({ code: "INVALID_BACKTEST_CONFIG" });
  if (diagnostic?.breakEvenDiagnostic && (priorStopMode !== "STOP_FIRST" || diagnostic.breakoutDiagnostic)) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }
  if (priorStopMode !== "EVALUATE_ALWAYS" && (priorStopMode !== "STOP_FIRST" || dailyMode !== "PREVIOUS_MARK")) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }
  if (dailyMode !== "CURRENT_CLOSE" && (dailyMode !== "PREVIOUS_MARK" || passiveAnchor !== "SETTLEMENT_CLOSE")) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }
  if (passiveAnchor !== "FILL_PRICE" && (passiveAnchor !== "SETTLEMENT_CLOSE" || marketMode !== "PAPER_WAKE")) {
    return err({ code: "INVALID_BACKTEST_CONFIG" });
  }
  if (marketMode !== "NEXT_OPEN" && (
    marketMode !== "PAPER_WAKE" || config.intervalMs !== 300_000 || diagnostic?.warmup !== 200 ||
    config.paperSignalPolicy?.enabled !== true || config.paperSignalPolicy.executionStyle !== "LIMIT_PASSIVE" ||
    !config.paperSignalPolicy.riskBudgetSizing || (config.protectiveExit && config.protectiveExit.mode !== "NONE") ||
    config.regimeFilter || config.regimePermissions || config.regimeConditionalSizing
  )) return err({ code: "INVALID_BACKTEST_CONFIG" });
  const required = requiredIndicatorCandles(config.indicators);
  const warmup = diagnostic?.warmup ?? required;
  if (diagnostic && (
    !Number.isSafeInteger(warmup) || warmup < required || (!step && warmup >= candles.length) ||
    config.paperSignalPolicy?.passiveExecution !== "NEXT_PRIMARY_CLOSE" ||
    !config.paperSignalPolicy.allowShort || config.paperSignalPolicy.candleLimit !== warmup ||
    options?.executionCandles !== undefined || config.fundingRates !== undefined
  )) return err({ code: "INVALID_BACKTEST_CONFIG" });
  if (
    preparedIndicators !== undefined &&
    !validPreparedIndicators(
      preparedIndicators,
      validated.value,
      config.indicators,
      // A diagnostic cache may omit the unused preheat prefix entirely.
      diagnostic && preparedIndicators.snapshots[required - 1] === null ? warmup : required,
    )
  ) {
    return err({ code: "INVALID_PREPARED_INDICATORS" });
  }
  const prior = step?.previous;
  let portfolio: PaperPortfolio = prior?.portfolio ?? {
    cash: config.initialCapital,
    positionQuantity: 0,
    averagePrice: 0,
  };
  const trades: PaperTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  let previousIndicators: IndicatorSnapshot | null = step?.seed ?? null;
  let lastTradeAt: number | null = prior?.lastTradeAt ?? null;
  let realizedPnl = prior?.realizedPnl ?? 0;
  let dailyRiskWindow: DailyRiskWindow | null = prior?.dailyRiskWindow ?? null;
  let lastDailyPnl = prior?.lastDailyPnl ?? 0;
  let previousMark: PaperValuationMark | null = prior?.previousMark ?? null;
  const assessDailyRisk = (phase: ReplayDailyRiskPhase, wakeAt: number, mark: PaperValuationMark | null) =>
    resolvePaperReplayDailyRisk({
      phase, currentWindow: dailyRiskWindow, currentDailyPnl: lastDailyPnl, wakeAt,
      valuation: { cash: portfolio.cash, positionQuantity: portfolio.positionQuantity, mark, asOf: wakeAt },
    });
  type PendingOrder =
    | { readonly at: "OPEN"; readonly intent: OrderIntent }
    | { readonly at: "CLOSE"; readonly passive: PendingPassiveOrder };
  let pendingOrders: PendingOrder[] = [];
  if (prior && prior.pending !== null) {
    const intent = prior.pending;
    const start = prior.closeAt - config.intervalMs;
    const decisionId = `${config.runId}:decision:${start}`;
    const key = createClientOrderId(config.agentId, `${config.runId}:${start}`, decisionId, 0);
    if (!key.ok || intent?.clientOrderId !== key.value || intent.decisionId !== decisionId ||
        intent.productId !== config.productId || intent.type !== "LIMIT" ||
        (intent.side !== "BUY" && intent.side !== "SELL") || !Array.isArray(intent.strategyIds) ||
        !intent.strategyIds.every(id => typeof id === "string") || !createOrderIntent(intent).ok) {
      return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_INTENT" });
    }
    const restored = acceptPassiveOrder(intent, prior.closeAt, config.intervalMs, prior.protection);
    if (!restored.ok) return restored;
    pendingOrders.push({ at: "CLOSE", passive: restored.value });
  }
  const protectivePolicy = config.protectiveExit ?? ({ mode: "NONE" } as const);
  let activeProtectivePolicy: ActiveProtectiveExitPolicy | null =
    protectivePolicy.mode === "NONE"
      ? null
      : protectivePolicy.mode === "REGIME_CONDITIONAL"
        ? resolveRegimeExitArm(protectivePolicy, null)
        : protectivePolicy;
  type ProtectiveActor = ActorRefFrom<typeof protectiveOrderMachine>;
  const protectiveState: { actor: ProtectiveActor | null } = { actor: null };
  let protectivePositionSequence = 0;
  const protectiveExits: ProtectiveExitExecution[] = [];
  const paperPolicy = config.paperSignalPolicy?.enabled === true
    ? economic?.atrAdaptiveTrailing
      ? { ...config.paperSignalPolicy, protectionOptions: { atrAdaptiveTrailing: true } }
      : config.paperSignalPolicy
    : null;
  const allowPaperShort = paperPolicy?.allowShort === true;
  const passiveExecution = paperPolicy?.passiveExecution;
  const passiveJournal: PassiveReplayEntry[] = [];
  const paperCandleLimit = paperPolicy?.candleLimit ?? 200;
  const effectiveBroker: PaperBrokerConfig = allowPaperShort
    ? { ...config.broker, allowShort: true }
    : config.broker;
  let paperProtection: PaperPositionProtection | null = prior?.protection ?? null;
  let paperPositionEnteredAt: number | null = prior?.enteredAt ?? null;
  const signalDiagnosticObservations: SignalDiagnosticObservation[] = [];
  const allocationDiagnosticObservations: AllocationDiagnosticObservation[] = [];
  const regimePolicy = config.regimeFilter ?? null;
  // INV-P1 : absente de la config, la table par défaut est utilisée —
  // bit-exact V1. INV-P3 : source unique models/, aucune table locale.
  const regimePermissions =
    config.regimePermissions ?? DEFAULT_REGIME_PERMISSIONS;
  const regimeActor =
    regimePolicy === null
      ? null
      : createActor(regimeFilterMachine, { input: { policy: regimePolicy } });
  regimeActor?.start();
  // INV-S2 garantit : sizing ⇒ regimeFilter ⇒ regimeActor ≠ null.
  const regimeConditionalSizing = config.regimeConditionalSizing ?? null;
  const regimeCounters = {
    observationsFed: 0,
    signalsPassed: 0,
    signalsFiltered: 0,
  };
  const deniedByStrategy = new Map<string, number>();
  const passedByRegime: Record<RegimeKind, number> = {
    BULLISH: 0,
    BEARISH: 0,
    RANGE: 0,
  };
  const deniedByRegime: Record<RegimeKind, number> = {
    BULLISH: 0,
    BEARISH: 0,
    RANGE: 0,
  };
  const countDenied = (strategyId: string): void => {
    regimeCounters.signalsFiltered += 1;
    deniedByStrategy.set(strategyId, (deniedByStrategy.get(strategyId) ?? 0) + 1);
  };

  // INV-F7 : coût de funding déduit du cash à la clôture de chaque
  // bougie couverte (position ouverte). Aucun effet sans série (INV-F1).
  let fundingPaid = 0;
  const applyFundingCost = (candle: Candle, rateIndex: number): void => {
    const rate = config.fundingRates?.[rateIndex];
    if (rate === undefined || portfolio.positionQuantity === 0) return;
    const cost = portfolio.positionQuantity * candle.close * rate;
    fundingPaid += cost;
    portfolio = { ...portfolio, cash: portfolio.cash - cost };
  };
  // Double usage de la série (models/funding-rate-strategy.md §6) :
  // l'indicateur reçoit le suffixe aligné sur les bougies du préfixe
  // évalué (alignement suffixe, §4). Prepared path non concerné : les
  // snapshots préparés font autorité sur les valeurs d'indicateur.
  const fundingInputFor = (
    candleCount: number,
  ): { readonly rates: readonly number[]; readonly avgPeriod: number } | undefined => {
    const rates = config.fundingRates;
    if (rates === undefined) return undefined;
    return {
      rates: rates.slice(Math.max(0, candleCount - FUNDING_AVG_PERIOD), candleCount),
      avgPeriod: FUNDING_AVG_PERIOD,
    };
  };

  const actorFailure = (): BacktestReplayError | null => {
    const actor = protectiveState.actor;
    if (actor?.getSnapshot().matches("failed")) {
      return {
        code: "PROTECTIVE_ORDER_FAILURE",
        cause:
          actor.getSnapshot().context.lastError ??
          ({ code: "INVALID_PROTECTIVE_SEQUENCE" } as const),
      };
    }
    return null;
  };

  const executeTriggeredProtectiveExit = (
    candle: Candle,
  ): BacktestReplayError | null => {
    const actor = protectiveState.actor;
    if (actor === null) return null;
    const snapshot = actor.getSnapshot();
    if (snapshot.matches("failed")) return actorFailure();
    if (!snapshot.matches("triggered")) return null;
    const resolution = snapshot.context.resolution;
    const plan = snapshot.context.plan;
    if (
      resolution === null ||
      plan === null ||
      portfolio.positionQuantity <= 0
    ) {
      return {
        code: "PROTECTIVE_ORDER_FAILURE",
        cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
      };
    }
    const quantity = portfolio.positionQuantity;
    const intent = createOrderIntent({
      clientOrderId: `${config.runId}:protective:${protectivePositionSequence}:${candle.start}`,
      decisionId: `${config.runId}:protective:${candle.start}`,
      strategyIds: [`protective-${resolution.kind.toLowerCase()}`],
      productId: config.productId,
      side: "SELL",
      type: "MARKET",
      quantity,
      limitPrice: null,
    });
    if (!intent.ok) {
      return { code: "PROTECTIVE_ORDER_FAILURE", cause: intent.error };
    }
    const execution = executePaperOrder(
      portfolio,
      intent.value,
      resolution.referencePrice,
      candle.start,
      config.broker,
    );
    if (!execution.ok) {
      return { code: "BROKER_FAILURE", cause: execution.error };
    }
    portfolio = execution.value.portfolio;
    trades.push(execution.value.trade);
    lastTradeAt = candle.start;
    protectiveExits.push(
      Object.freeze({
        ...resolution,
        positionId: plan.positionId,
        quantity,
        fillId: execution.value.trade.fill.fillId,
        fillPrice: execution.value.trade.fill.price,
      }),
    );
    protectiveState.actor = null;
    return null;
  };

  const armProtectivePlan = (
    candle: Candle,
    atr: number | null,
  ): BacktestReplayError | null => {
    if (activeProtectivePolicy === null || portfolio.positionQuantity <= 0) {
      return null;
    }
    protectivePositionSequence += 1;
    const actor = createActor(protectiveOrderMachine, {
      input: { policy: activeProtectivePolicy },
    }).start();
    actor.send({
      type: "ARM_REQUESTED",
      positionId: `${config.runId}:position:${protectivePositionSequence}`,
      quantity: portfolio.positionQuantity,
      averageEntryPrice: portfolio.averagePrice,
      atr,
      armedAt: candle.start,
    });
    protectiveState.actor = actor;
    return actorFailure();
  };

  const armProtectivePosition = (
    candle: Candle,
    atr: number | null,
  ): BacktestReplayError | null => {
    const failure = armProtectivePlan(candle, atr);
    if (failure !== null) return failure;
    const actor = protectiveState.actor;
    if (actor === null) return null;
    actor.send({ type: "CANDLE_OPENED", start: candle.start, open: candle.open });
    return actorFailure() ?? executeTriggeredProtectiveExit(candle);
  };

  const firstIndex = step ? validated.value.length - 1 : 0;
  for (let index = firstIndex; index < validated.value.length; index += 1) {
    const candle = validated.value[index];
    if (candle === undefined) continue;
    const decisionAt = passiveExecution === undefined
      ? candle.start
      : candle.start + config.intervalMs;
    if (!Number.isSafeInteger(decisionAt)) return err({ code: "INVALID_BACKTEST_CONFIG" });
    const decisionIndex = step ? warmup + (prior?.revision ?? 0) : index;
    if (diagnostic && decisionIndex >= warmup) await diagnostic.beforeStep(decisionIndex);
    // Open on the published book BEFORE the first settlement of the UTC day.
    const wakeAt = decisionAt + 1;
    let currentMark: PaperValuationMark | null = null;
    let opening: Omit<NonNullable<ParityRow["dailyOpening"]>, "beforeRiskPnl" | "publishedPnl"> | undefined;
    if (dailyMode === "PREVIOUS_MARK" && decisionIndex >= warmup) {
      const start = assessDailyRisk("OPEN", wakeAt, previousMark);
      if (!start.ok) return err(start.error);
      if (start.value.window.utcDayStart !== dailyRiskWindow?.utcDayStart) {
        opening = {
          openingEquity: start.value.window.openingEquity,
          previousCash: portfolio.cash, previousQuantity: portfolio.positionQuantity,
          previousMark: previousMark && { price: previousMark.price, candleClosedAt: previousMark.candleClosedAt },
        };
      }
      dailyRiskWindow = start.value.window;
      lastDailyPnl = start.value.dailyPnl;
      currentMark = { price: candle.close, source: "HYPERLIQUID_CANDLE_CLOSE", timeframe: "FIVE_MINUTE",
        candleClosedAt: decisionAt, maxMarketStalenessMs: config.intervalMs + 1 };
    }
    let reduction: OrderIntent | null = null;
    const settlements: ParitySettlement[] | undefined = diagnostic ? [] : undefined;
    const executionBucket = executionSchedule.value.buckets[index - firstIndex];
    if (executionBucket === undefined) {
      return err({
        code: "INVALID_EXECUTION_CANDLES",
        cause: { code: "MISALIGNED_EXECUTION_RANGE" },
      });
    }

    for (const [executionIndex, executionCandle] of
      executionBucket.executionCandles.entries()) {
      const actorAtOpen = protectiveState.actor;
      if (actorAtOpen !== null) {
        if (!actorAtOpen.getSnapshot().matches({ armed: "awaitingOpen" })) {
          return err({
            code: "PROTECTIVE_ORDER_FAILURE",
            cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
          });
        }
        actorAtOpen.send({
          type: "CANDLE_OPENED",
          start: executionCandle.start,
          open: executionCandle.open,
        });
        const failure =
          actorFailure() ?? executeTriggeredProtectiveExit(executionCandle);
        if (failure !== null) return err(failure);
      }

      const lastExecution = executionIndex === executionBucket.executionCandles.length - 1;
      if (executionIndex === 0 || lastExecution) {
        for (const pending of pendingOrders) {
          const positionBefore = portfolio.positionQuantity;
          let execution: PaperExecution;
          if (pending.at === "CLOSE") {
            if (!lastExecution) continue;
            const settled = settlePassiveOrder(
              pending.passive, candle, config.productId, config.intervalMs, portfolio, effectiveBroker,
            );
            if (!settled.ok) return settled;
            const parent = pending.passive.snapshot.context.order;
            const route = resolvePaperReplayPriorStop({
              mode: priorStopMode, resolution: settled.value.resolution, parent, positionQuantity: positionBefore,
            });
            if (route.kind === "INVALID_PRIOR_STOP") {
              return err({ code: "PASSIVE_ORDER_FAILURE", cause: route.kind });
            }
            if (route.kind === "REDUCE") {
              const original = pending.passive.intent;
              const key = createClientOrderId(parent.clientOrderId, original.decisionId, route.intent.decisionId, 0);
              if (!key.ok || pendingOrders.length !== 1 || parent.productId !== config.productId ||
                original.productId !== parent.productId || original.clientOrderId !== parent.clientOrderId) {
                return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_PRIOR_STOP" });
              }
              const intent = createOrderIntent({ ...original, ...route.intent, clientOrderId: key.value });
              if (!intent.ok) return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_PRIOR_STOP" });
              reduction = intent.value;
            }
            passiveJournal.push(settled.value.entry);
            if (settled.value.execution === null) {
              if (settlements) {
                const { clientOrderId, decisionClose, outcome } = settled.value.entry;
                if (outcome !== "EXPIRED" && outcome !== "CANCELLED") {
                  return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_OBSERVATION" });
                }
                settlements.push({
                  clientOrderId, parentClose: decisionClose, outcome,
                  reason: outcome === "EXPIRED" ? "LIMIT_NOT_CROSSED" : "PRIOR_STOP",
                  executedAt: null, referencePrice: null, price: null, fee: null,
                  quantity: null, protection: paperProtection,
                });
              }
              continue;
            }
            execution = settled.value.execution;
          } else {
            if (executionIndex !== 0) continue;
            const order = allowPaperShort
              ? pending.intent
              : capSpotOrder(
                  pending.intent, portfolio, executionCandle.open, effectiveBroker, config.minNetQuantity,
                );
            if (order === null) continue;
            if (paperPolicy !== null && !evaluatePaperPassiveLimitFill({
              orderType: order.type,
              side: order.side,
              limitPrice: order.limitPrice,
              executionCandle,
            }).filled) continue;
            const result = executePaperOrder(
              portfolio, order, executionCandle.open, executionCandle.start, effectiveBroker,
            );
            if (!result.ok) return err({ code: "BROKER_FAILURE", cause: result.error });
            execution = result.value;
          }
          portfolio = execution.portfolio;
          trades.push(execution.trade);
          lastTradeAt = execution.trade.fill.executedAt;

          const partialReduction = pending.at === "CLOSE" &&
            Math.sign(positionBefore) === Math.sign(portfolio.positionQuantity) &&
            Math.abs(portfolio.positionQuantity) < Math.abs(positionBefore);
          if (paperPolicy !== null && !partialReduction) {
            const effectiveProtectionRisk = resolveEffectivePaperProtectionRisk(
              config.intervalMs,
              config.risk,
              paperPolicy.policy,
            );
            if (portfolio.positionQuantity !== 0 && portfolio.averagePrice > 0) {
              // INV-PSP2 : l'horodatage d'entrée est la clôture de la bougie
              // d'exécution afin que la bougie d'entrée ne soit jamais classée
              // post-entrée sur ses mèches.
              paperPositionEnteredAt = pending.at === "CLOSE"
                ? lastTradeAt
                : executionCandle.start + config.intervalMs;
              const anchorPrice = execution.trade.fill.price;
              let anchor = {
                start: pending.at === "CLOSE" ? candle.start : executionCandle.start,
                high: anchorPrice, low: anchorPrice, close: anchorPrice,
              };
              if (diagnostic && pending.at === "CLOSE" && config.intervalMs === 300_000) {
                const resolved = resolvePassiveProtectionAnchor({
                  mode: passiveAnchor,
                  decisionClose: pending.passive.snapshot.context.order.decisionClose,
                  intervalMs: config.intervalMs, executedAt: lastTradeAt,
                  fillPrice: anchorPrice, settlementCandle: candle,
                });
                if (resolved.kind === "INVALID") return err({ code: "INVALID_BACKTEST_CONFIG" });
                anchor = resolved.candle;
              }
              const effectiveProtectionOpts = resolveEffectivePaperProtectionOptions(
                paperPolicy.policy,
                paperPolicy.protectionOptions,
              );
              paperProtection = resolvePaperPositionProtection(null, {
                positionQuantity: portfolio.positionQuantity,
                averagePrice: portfolio.averagePrice,
                enteredAt: paperPositionEnteredAt,
                candles: [anchor],
                timeframeMs: config.intervalMs,
                ...(previousIndicators?.atr === undefined
                  ? {}
                  : { atr: previousIndicators.atr }),
                risk: effectiveProtectionRisk,
                ...(effectiveProtectionOpts === undefined
                  ? {}
                  : { options: effectiveProtectionOpts }),
              });
            } else {
              paperPositionEnteredAt = null;
              paperProtection = null;
            }
          }

          if (settlements) {
            const { clientOrderId, price, executedAt, fee, quantity } = execution.trade.fill;
            realizedPnl += execution.trade.realizedPnl;
            settlements.push({
              clientOrderId, parentClose: pending.at === "CLOSE"
                ? pending.passive.snapshot.context.order.decisionClose : executionCandle.start,
              outcome: "FILLED", reason: null, price, executedAt, fee, quantity,
              referencePrice: pending.at === "CLOSE" ? pending.passive.intent.limitPrice : executionCandle.open,
              protection: paperProtection,
            });
          }
          if (activeProtectivePolicy !== null) {
            const positionAfter = portfolio.positionQuantity;
            const tolerance =
              Math.max(1, Math.abs(positionBefore), Math.abs(positionAfter)) *
              Number.EPSILON *
              16;
            if (positionAfter === 0) {
              const actorToCancel = protectiveState.actor;
              if (actorToCancel !== null) {
                actorToCancel.send({
                  type: "CANCEL_REQUESTED",
                  reason: "POSITION_CLOSED",
                });
                if (!actorToCancel.getSnapshot().matches("cancelled")) {
                  return err({
                    code: "PROTECTIVE_ORDER_FAILURE",
                    cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
                  });
                }
                protectiveState.actor = null;
              }
            } else if (positionAfter > positionBefore + tolerance) {
              const actorToIncrease = protectiveState.actor;
              if (actorToIncrease === null) {
                const failure = armProtectivePosition(
                  executionCandle,
                  previousIndicators?.atr ?? null,
                );
                if (failure !== null) return err(failure);
              } else {
                actorToIncrease.send({
                  type: "POSITION_INCREASED",
                  quantity: positionAfter,
                  averageEntryPrice: portfolio.averagePrice,
                  atr: previousIndicators?.atr ?? null,
                  updatedAt: executionCandle.start,
                });
                const failure = actorFailure();
                if (failure !== null) return err(failure);
              }
            } else if (positionAfter < positionBefore - tolerance) {
              const actorToReduce = protectiveState.actor;
              if (actorToReduce === null) {
                return err({
                  code: "PROTECTIVE_ORDER_FAILURE",
                  cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
                });
              }
              actorToReduce.send({
                type: "POSITION_REDUCED",
                quantity: positionAfter,
                updatedAt: executionCandle.start,
              });
              const failure = actorFailure();
              if (failure !== null) return err(failure);
            }
          }
        }
        if (lastExecution) pendingOrders = [];
      }

      const actorAtRange = protectiveState.actor;
      if (actorAtRange !== null) {
        if (!actorAtRange.getSnapshot().matches({ armed: "awaitingRange" })) {
          return err({
            code: "PROTECTIVE_ORDER_FAILURE",
            cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
          });
        }
        actorAtRange.send({
          type: "CANDLE_RANGE_REPLAYED",
          start: executionCandle.start,
          high: executionCandle.high,
          low: executionCandle.low,
        });
        const failure =
          actorFailure() ?? executeTriggeredProtectiveExit(executionCandle);
        if (failure !== null) return err(failure);
      }
    }

    if (decisionIndex < warmup - 1) {
      applyFundingCost(candle, index);
      equityCurve.push(
        Object.freeze({
          at: decisionAt,
          equity: portfolio.cash + portfolio.positionQuantity * candle.close,
        }),
      );
      continue;
    }

    const history = validated.value.slice(diagnostic ? index + 1 - warmup : 0, index + 1);
    // A durable stop reduction joins the ordinary path only at risk. It must not
    // consume this bar's indicators, advance the strategy state or refresh the stop.
    let evaluated: IndicatorSnapshot | null = null;
    let signals: readonly Signal[] = [];
    let orders: readonly OrderIntent[];
    let rawNetQuantity: number;
    let executionStyle: "MARKET" | "LIMIT_PASSIVE" | undefined;
    if (reduction !== null) {
      orders = [reduction];
      rawNetQuantity = reduction.quantity;
      executionStyle = "MARKET";
    } else {
      const preparedSnapshot = step?.indicators ?? preparedIndicators?.snapshots[index];
      const indicatorResult =
        preparedSnapshot === undefined || preparedSnapshot === null
          ? await computeIndicators(
              history,
              config.indicators,
              undefined,
              fundingInputFor(history.length),
            )
          : ok(preparedSnapshot);
      if (!indicatorResult.ok) {
        return err({ code: "INDICATOR_FAILURE", cause: indicatorResult.error });
      }

      if (diagnostic && decisionIndex === warmup - 1) {
        // Seed the previous snapshot without evaluating or admitting any order.
        previousIndicators = indicatorResult.value;
        equityCurve.push(Object.freeze({ at: decisionAt, equity: portfolio.cash }));
        continue;
      }
      const signalResult = config.strategies.evaluateAll({
        productId: config.productId,
        candles: history,
        indicators: indicatorResult.value,
        previousIndicators,
        positionSide:
          portfolio.positionQuantity > 0
            ? "LONG"
            : portfolio.positionQuantity < 0
              ? "SHORT"
              : "FLAT",
      });
      if (!signalResult.ok) {
        return err({ code: "STRATEGY_FAILURE", cause: signalResult.error });
      }
      for (const signal of signalResult.value) {
        signalDiagnosticObservations.push(
          Object.freeze({
            strategyId: signal.strategyId,
            side: signal.side,
            confidence: signal.confidence,
            suggestedSize: signal.suggestedSize,
            referencePrice: candle.close,
          }),
        );
      }

      let gatedSignals = signalResult.value;
      if (regimeActor !== null) {
        const indicatorSnapshot = indicatorResult.value;
        if (
          Number.isFinite(indicatorSnapshot.emaFast) &&
          indicatorSnapshot.emaFast > 0 &&
          Number.isFinite(indicatorSnapshot.emaSlow) &&
          indicatorSnapshot.emaSlow > 0
        ) {
          regimeActor.send({
            type: "CANDLE_CLOSED",
            observation: {
              start: indicatorSnapshot.candleClosedAt,
              emaFast: indicatorSnapshot.emaFast,
              emaSlow: indicatorSnapshot.emaSlow,
            },
          });
          regimeCounters.observationsFed += 1;
        }
        const regimeSnapshot = regimeActor.getSnapshot();
        if (regimeSnapshot.matches("failed")) {
          return err({ code: "REGIME_FILTER_FAILURE" });
        }
        const activeRegime = regimeSnapshot.context.regime;
        if (protectivePolicy.mode === "REGIME_CONDITIONAL") {
          const nextArm = resolveRegimeExitArm(protectivePolicy, activeRegime);
          if (!activeProtectivePolicyEquals(nextArm, activeProtectivePolicy)) {
            const existingActor = protectiveState.actor;
            if (existingActor !== null) {
              existingActor.send({
                type: "CANCEL_REQUESTED",
                reason: "REGIME_CHANGED",
              });
              if (!existingActor.getSnapshot().matches("cancelled")) {
                return err({
                  code: "PROTECTIVE_ORDER_FAILURE",
                  cause: { code: "INVALID_PROTECTIVE_SEQUENCE" },
                });
              }
              protectiveState.actor = null;
            }
            activeProtectivePolicy = nextArm;
            if (nextArm !== null && portfolio.positionQuantity > 0) {
              const failure = armProtectivePlan(
                candle,
                previousIndicators?.atr ?? null,
              );
              if (failure !== null) return err(failure);
            }
          }
        }
        const allowedSignals = [];
        for (const signal of signalResult.value) {
          const permission =
            activeRegime === null
              ? null
              : resolveRegimePermission(
                  activeRegime,
                  signal.strategyId,
                  regimePermissions,
                );
          if (permission?.ok && permission.value) {
            allowedSignals.push(signal);
            regimeCounters.signalsPassed += 1;
            if (activeRegime !== null) passedByRegime[activeRegime] += 1;
          } else {
            countDenied(signal.strategyId);
            if (activeRegime !== null) deniedByRegime[activeRegime] += 1;
          }
        }
        gatedSignals = allowedSignals;
        // Sizing conditionné par régime (models/regime-sizing.md §3) :
        // recalibrage de la confiance des signaux autorisés entre le gate
        // et l'allocation (l'allocateur consomme confidence). INV-S1 :
        // bras IDENTITY court-circuité — aucun signal touché, bit-exact.
        // INV-S4 : HOLD et stratégies non calibrables inchangés.
        if (regimeConditionalSizing !== null) {
          const sizingProfile = resolveRegimeSizingProfile(
            regimeConditionalSizing,
            activeRegime,
          );
          if (sizingProfile !== "IDENTITY") {
            const recalibrated = [];
            for (const signal of gatedSignals) {
              if (
                signal.side === "HOLD" ||
                !isCalibratedStrategyId(signal.strategyId)
              ) {
                recalibrated.push(signal);
                continue;
              }
              const calibrated = calibrateConfidence(
                sizingProfile,
                signal.confidence,
              );
              if (!calibrated.ok) {
                return err({ code: "REGIME_SIZING_FAILURE" });
              }
              recalibrated.push({ ...signal, confidence: calibrated.value });
            }
            gatedSignals = recalibrated;
          }
        }
      }

      let allocationSignals: readonly Signal[] = gatedSignals;
      let capitalAvailable = Math.max(0, portfolio.cash);
      let maxDecisionNotional = config.maxDecisionNotional;
      let orderBooks:
        | Readonly<Record<string, { readonly bestBid: number; readonly bestAsk: number; readonly spreadBps: number }>>
        | undefined;

      if (paperPolicy !== null) {
        const candleWindow = validated.value.slice(
          Math.max(0, index + 1 - paperCandleLimit),
          index + 1,
        );
        const effectiveProtectionRisk = resolveEffectivePaperProtectionRisk(
          config.intervalMs,
          config.risk,
          paperPolicy.policy,
        );
        const effectiveProtectionOpts = resolveEffectivePaperProtectionOptions(
          paperPolicy.policy,
          paperPolicy.protectionOptions,
        );
        const priorPaperProtection = paperProtection;
        paperProtection = resolvePaperPositionProtection(priorPaperProtection, {
          positionQuantity: portfolio.positionQuantity,
          averagePrice: portfolio.averagePrice,
          enteredAt: paperPositionEnteredAt,
          candles: candleWindow,
          timeframeMs: config.intervalMs,
          ...(indicatorResult.value.atr === undefined
            ? {}
            : { atr: indicatorResult.value.atr }),
          risk: effectiveProtectionRisk,
          ...(effectiveProtectionOpts === undefined
            ? {}
            : { options: effectiveProtectionOpts }),
        });
        const samePositionPriorStop =
          priorPaperProtection !== null &&
          paperProtection !== null &&
          priorPaperProtection.side === paperProtection.side &&
          priorPaperProtection.averagePrice === paperProtection.averagePrice &&
          priorPaperProtection.enteredAt === paperProtection.enteredAt
            ? priorPaperProtection.stopLossPrice
            : undefined;

        const leader = paperPolicy.leaderIndicatorsByStart?.[candle.start];
        // La clé date les observations sans horodatage. Un snapshot daté
        // conserve son identité pour que le modèle écarte toute discordance.
        const leaderIndicators = leader === undefined
          ? null
          : { candleClosedAt: candle.start, ...leader };
        let forceMarketExecution = false;
        let wickTakeProfitPrice: number | null = null;

        if (
          portfolio.positionQuantity !== 0 &&
          portfolio.averagePrice > 0 &&
          paperProtection !== null
        ) {
          const exitDecision = evaluatePaperOpenPositionExit({
            productId: config.productId,
            timeframeMs: config.intervalMs,
            positionQuantity: portfolio.positionQuantity,
            averagePrice: portfolio.averagePrice,
            enteredAt: paperPositionEnteredAt,
            lastCandle: candle,
            protection: paperProtection,
            ...(samePositionPriorStop === undefined
              ? {}
              : { wickStopLossPrice: samePositionPriorStop }),
            indicators: indicatorResult.value,
            leaderIndicators,
            signals: gatedSignals,
            ...(paperPolicy.policy === undefined
              ? {}
              : { policy: paperPolicy.policy }),
          });
          if (exitDecision.kind === "EXIT") {
            const exitSignal = createSignal({
              strategyId: gatedSignals[0]?.strategyId ?? "paper-exit",
              productId: config.productId,
              side: exitDecision.side,
              confidence: 1,
              suggestedSize: exitDecision.quantity,
              reasonCode: exitDecision.reasonCode,
            });
            if (exitSignal.ok) {
              allocationSignals = Object.freeze([exitSignal.value]);
              forceMarketExecution = exitDecision.forceMarketExecution;
              wickTakeProfitPrice = exitDecision.wickTakeProfitPrice;
            }
          } else {
            allocationSignals = exitDecision.signals;
          }
        } else if (portfolio.positionQuantity === 0) {
          const filtered = filterPaperEntrySignals({
            productId: config.productId,
            timeframeMs: config.intervalMs,
            triggeredAt: candle.start + config.intervalMs,
            lastTradeAt,
            riskCooldownMs: config.risk.cooldownMs,
            candles: candleWindow,
            indicators: indicatorResult.value,
            previousIndicators,
            leaderIndicators,
            signals: gatedSignals,
            ...(paperPolicy.policy === undefined
              ? {}
              : { policy: paperPolicy.policy }),
          });
          const scaled: Signal[] = [];
          for (const entry of filtered) {
            const experiment = diagnostic?.breakoutDiagnostic;
            if (experiment && entry.signal.side !== "HOLD" && resolvePaperBreakoutRegime({
              mode: experiment.mode,
              strategyId: entry.signal.strategyId,
              side: entry.signal.side,
              positionSide: "FLAT",
              timeframeMs: config.intervalMs,
              indicators: indicatorResult.value,
            }) === "SKIP_BREAKOUT") {
              experiment.record(entry.signal.productId, candle.start + config.intervalMs, entry.signal.side);
              continue;
            }
            if (
              entry.sizeMultiplier === 1 &&
              entry.confidenceOverride === undefined
            ) {
              scaled.push(entry.signal);
            } else {
              const resized = createSignal({
                strategyId: entry.signal.strategyId,
                productId: entry.signal.productId,
                side: entry.signal.side,
                confidence: entry.confidenceOverride ?? entry.signal.confidence,
                suggestedSize: entry.signal.suggestedSize * entry.sizeMultiplier,
                reasonCode: entry.signal.reasonCode,
              });
              if (resized.ok) scaled.push(resized.value);
            }
          }
          allocationSignals = Object.freeze(scaled);
        }

        const riskBudgetSizing =
          paperPolicy.riskBudgetSizing ??
          (allowPaperShort ||
            paperPolicy.policy?.riskBudgetEquityRatio !== undefined);
        const bounds = computePaperRiskBasedAllocationBounds({
          allowPaperShort,
          riskBudgetSizing,
          cash: portfolio.cash,
          positionQuantity: portfolio.positionQuantity,
          lastClose: candle.close,
          maxDecisionNotional: config.maxDecisionNotional,
          ...(indicatorResult.value.atr === undefined
            ? {}
            : { atr: indicatorResult.value.atr }),
          risk: config.risk,
          ...(paperPolicy.policy === undefined
            ? {}
            : { policy: paperPolicy.policy }),
        });
        capitalAvailable = bounds.freeCollateral;
        maxDecisionNotional = bounds.effectiveMaxDecisionNotional;
        executionStyle = forceMarketExecution
          ? "MARKET"
          : paperPolicy.executionStyle;
        const syntheticBook = forceMarketExecution
          ? null
          : wickTakeProfitPrice !== null
            ? Object.freeze({
                bestBid: wickTakeProfitPrice,
                bestAsk: wickTakeProfitPrice,
                spreadBps: 0,
              })
            : resolvePaperPassiveBook({
                fetchedBook: null,
                executionMode: "paper",
                ...(executionStyle === undefined ? {} : { executionStyle }),
                lastClose: candle.close,
                ...(paperPolicy.policy?.syntheticPassiveHalfSpreadBps ===
                undefined
                  ? {}
                  : {
                      syntheticHalfSpreadBps:
                        paperPolicy.policy.syntheticPassiveHalfSpreadBps,
                    }),
              });
        if (syntheticBook !== null) {
          orderBooks = { [config.productId]: syntheticBook };
        }
      }

      const allocationInput = {
        agentId: config.agentId,
        cycleId: `${config.runId}:${candle.start}`,
        decisionId: `${config.runId}:decision:${candle.start}`,
        signals: allocationSignals,
        marketPrices: { [config.productId]: candle.close },
        capitalAvailable,
        maxDecisionNotional,
        minNetQuantity: config.minNetQuantity,
        ...(executionStyle === undefined ? {} : { executionStyle }),
        ...(orderBooks === undefined ? {} : { orderBooks }),
        ...(paperPolicy !== null
          ? {
              positionQuantities: {
                [config.productId]: portfolio.positionQuantity,
              },
              closeFullPositionOnSell: true,
              allowShort: allowPaperShort,
              combineMode: "MAX" as const,
            }
          : {}),
      };
      const experiment = abc && allocatePaperAbc(allocationInput, abc.arm, abc.configHash);
      if (experiment === "INVALID") return err({ code: "INVALID_BACKTEST_CONFIG" });
      if (experiment?.omitted) abc?.record(experiment.omission);
      const allocation = experiment?.allocation ?? allocateSignals(allocationInput);
      if (!allocation.ok) {
        return err({ code: "ALLOCATION_FAILURE", cause: allocation.error });
      }
      rawNetQuantity = Math.abs(
        allocation.value.netQuantities[config.productId] ?? 0,
      );
      evaluated = indicatorResult.value;
      signals = signalResult.value;
      orders = allocation.value.orders;
    }
    const fullCloseRequested =
      paperPolicy !== null && portfolio.positionQuantity !== 0
        ? orders.reduce(
            (maxQty, order) =>
              (portfolio.positionQuantity > 0 && order.side === "SELL") ||
              (portfolio.positionQuantity < 0 && order.side === "BUY")
                ? Math.max(maxQty, order.quantity)
                : maxQty,
            0,
          )
        : 0;
    const requestedNetQuantity = Math.max(rawNetQuantity, fullCloseRequested);
    const requestedNetNotional = requestedNetQuantity * candle.close;
    let allocatedNotional = 0;

    const approvedOrders: OrderIntent[] = [];
    let portfolioRejection: PortfolioConsolidatedReasonCode | null = null;
    const rejectedReasonCodes: RiskRejectionReasonCode[] = [];
    let spotInexecutableNotional = 0;
    // Fenêtre daily-risk (models/daily-pnl-fidelity.md INV-P1) : roulée à
    // chaque candle évalué, miroir du live qui roule à chaque cycle. En
    // ONE_DAY aligné UTC, chaque candle rouvre la fenêtre (INV-P3).
    const equityCandle = portfolio.cash + portfolio.positionQuantity * candle.close;
    let dailyRisk: DailyRiskAssessment;
    if (currentMark) {
      const assessed = assessDailyRisk("BEFORE_RISK", wakeAt, currentMark);
      if (!assessed.ok) return err(assessed.error);
      dailyRisk = assessed.value;
      lastDailyPnl = dailyRisk.dailyPnl;
    } else {
      dailyRisk = resolveDailyRiskWindow(dailyRiskWindow, decisionAt, equityCandle);
    }
    dailyRiskWindow = dailyRisk.window;
    const effectiveRiskConfig: RiskConfig = allowPaperShort
      ? { ...config.risk, allowShort: true }
      : config.risk;
    for (const allocated of orders) {
      let order = allocated;
      if (passiveExecution && executionStyle === "LIMIT_PASSIVE") {
        if (allocated.type !== "LIMIT" || allocated.limitPrice === null) {
          return err({ code: "PASSIVE_ORDER_FAILURE", cause: "INVALID_INTENT" });
        }
        if (!allowPaperShort && allocated.side === "BUY") {
          const capped = capSpotOrder(
            allocated, portfolio, allocated.limitPrice,
            { feeBps: effectiveBroker.makerFeeBps ?? effectiveBroker.feeBps, slippageBps: 0 },
            config.minNetQuantity,
          );
          if (capped === null) {
            allocatedNotional += allocated.quantity * candle.close;
            spotInexecutableNotional += allocated.quantity * candle.close;
            continue;
          }
          order = capped;
        }
      }
      // INV-S3. Only the capped amount reaches risk. A partial cash cap
      // counts as neither a rejected order nor a dropped spot opportunity.
      allocatedNotional += order.quantity * candle.close;
      // Pré-validation spot amont (models/spot-prevalidation.md) : un
      // ordre inexécutable est abandonné AVANT le risk engine et
      // n'entame jamais sa métrique de rejet. Ignorée lorsque allowShort
      // est activé par la politique paper.
      if (!allowPaperShort) {
        const permission = resolveSpotPermission(
          order.side,
          order.quantity,
          portfolio.positionQuantity,
        );
        if (!permission.ok) {
          return err({
            code: "SPOT_PERMISSION_FAILURE",
            cause: permission.error,
          });
        }
        if (permission.value.status === "INEXECUTABLE") {
          spotInexecutableNotional += order.quantity * candle.close;
          continue;
        }
      }
      const atr = evaluated?.atr;
      const risk = checkRisk(
        order,
        {
          marketPrice: passiveExecution && order.limitPrice !== null
            ? Math.max(candle.close, order.limitPrice)
            : candle.close,
          currentPositionQuantity: portfolio.positionQuantity,
          otherExposureNotional: 0,
          dailyPnl: dailyRisk.dailyPnl,
          lastTradeAt,
          now: resolveRiskEvaluationTimestamp(decisionAt, lastTradeAt),
          killSwitchActive: false,
          ...(atr !== undefined && Number.isFinite(atr) && atr > 0 ? { atr } : {}),
        },
        effectiveRiskConfig,
      );
      if (!risk.ok) return err({ code: "RISK_FAILURE", cause: risk.error });
      if (risk.value.status === "REJECTED") {
        rejectedReasonCodes.push(risk.value.reasonCode);
        continue;
      }
      if (diagnostic) {
        portfolioRejection = diagnostic.propose(
          order, portfolio.positionQuantity, dailyRisk.dailyPnl, risk.value.projectedPositionNotional,
        );
        if (portfolioRejection !== null) continue;
      }
      approvedOrders.push(order);
    }
    if (requestedNetQuantity > config.minNetQuantity) {
      allocationDiagnosticObservations.push(
        Object.freeze({
          requestedNetNotional,
          allocatedNotional,
          spotInexecutableNotional,
          riskApprovedNotional: approvedOrders.reduce(
            (total, order) => total + order.quantity * candle.close,
            0,
          ),
          rejectedReasonCodes: Object.freeze(rejectedReasonCodes),
        }),
      );
    }
    let publishedEquity = equityCandle;
    let publishedDailyPnl = dailyRisk.dailyPnl;
    for (const intent of approvedOrders) {
      if (passiveExecution && intent.type === "LIMIT") {
        const accepted = acceptPassiveOrder(intent, decisionAt, config.intervalMs, paperProtection);
        if (!accepted.ok) return accepted;
        pendingOrders.push({ at: "CLOSE", passive: accepted.value });
      } else if (diagnostic && settlements && intent.type === "MARKET" && paperPolicy) {
        const plan = resolvePaperMarketExecution({
          mode: marketMode, decisionClose: decisionAt, decisionPrice: candle.close,
          wakeAt: decisionAt + 1, intervalMs: config.intervalMs,
        });
        if (plan.kind === "INVALID") return err({ code: "INVALID_BACKTEST_CONFIG" });
        if (plan.kind === "NEXT_OPEN") {
          pendingOrders.push({ at: "OPEN", intent });
          continue;
        }
        // Only the mirror settles on this step. Never enqueue the same intent for the next open.
        const result = executePaperOrder(
          portfolio, intent, plan.referencePrice, plan.executedAt, effectiveBroker,
        );
        if (!result.ok) return err({ code: "BROKER_FAILURE", cause: result.error });
        const { trade } = result.value;
        portfolio = result.value.portfolio;
        trades.push(trade);
        realizedPnl += trade.realizedPnl;
        lastTradeAt = trade.fill.executedAt;
        paperPositionEnteredAt = portfolio.positionQuantity === 0 ? null : lastTradeAt;
        const opts = resolveEffectivePaperProtectionOptions(paperPolicy.policy, paperPolicy.protectionOptions);
        paperProtection = paperPositionEnteredAt === null ? null : resolvePaperPositionProtection(null, {
          positionQuantity: portfolio.positionQuantity, averagePrice: portfolio.averagePrice,
          enteredAt: paperPositionEnteredAt, candles: history, timeframeMs: config.intervalMs,
          ...(evaluated?.atr === undefined ? {} : { atr: evaluated.atr }),
          risk: resolveEffectivePaperProtectionRisk(config.intervalMs, config.risk, paperPolicy.policy),
          ...(opts === undefined ? {} : { options: opts }),
        });
        publishedEquity = portfolio.cash + portfolio.positionQuantity * candle.close;
        if (!currentMark) publishedDailyPnl = resolveDailyRiskWindow(dailyRiskWindow, lastTradeAt, publishedEquity).dailyPnl;
        const { clientOrderId, price, executedAt, fee, quantity } = trade.fill;
        settlements.push({
          clientOrderId, parentClose: decisionAt, outcome: "FILLED", reason: null,
          price, executedAt, fee, quantity, referencePrice: plan.referencePrice, protection: paperProtection,
        });
      } else {
        pendingOrders.push({ at: "OPEN", intent });
      }
    }

    applyFundingCost(candle, index);
    equityCurve.push(
      Object.freeze({
        at: decisionAt,
        equity: portfolio.cash + portfolio.positionQuantity * candle.close,
      }),
    );
    if (currentMark) {
      const published = assessDailyRisk("PUBLISH", wakeAt, currentMark);
      if (!published.ok) return err(published.error);
      publishedDailyPnl = published.value.dailyPnl;
      lastDailyPnl = publishedDailyPnl;
      previousMark = currentMark;
    }
    if (diagnostic && settlements) {
      const order = orders[0];
      const pending = pendingOrders[0];
      // Carry only after the order and its settlement are final for this close.
      const experiment = diagnostic.breakEvenDiagnostic;
      if (experiment) {
        const next = resolvePaperBreakEven({
          mode: experiment.mode, protection: paperProtection, close: candle.close, closeAt: decisionAt,
          intervalMs: config.intervalMs, feeBps: config.broker.feeBps, slippageBps: config.broker.slippageBps,
          positionQuantity: portfolio.positionQuantity, averagePrice: portfolio.averagePrice,
          lastTradeAt, pending: pending !== undefined,
        });
        if (next.kind === "INVALID_BREAK_EVEN") return err({ code: "PASSIVE_ORDER_FAILURE", cause: next.kind });
        if (next.kind === "TIGHTEN" && paperProtection) {
          experiment.record(config.productId, decisionAt, candle.close, paperProtection, next.protection.stopLossPrice);
          paperProtection = next.protection;
        }
      }
      diagnostic.commit({
        productId: config.productId, closeAt: decisionAt, settlements,
        signals: signals.map(({ strategyId, side, confidence, suggestedSize, reasonCode }) =>
          ({ strategyId, side, confidence, suggestedSize, reasonCode })),
        order: order ? {
          clientOrderId: order.clientOrderId, type: order.type, side: order.side,
          quantity: order.quantity, limitPrice: order.limitPrice,
        } : null,
        admission: !order ? "NO_ACTION" : approvedOrders.length ? "APPROVED" : "REJECTED",
        rejection: portfolioRejection ?? rejectedReasonCodes[0] ?? null,
        dueAt: pending?.at === "CLOSE" ? decisionAt + config.intervalMs : null,
        ...portfolio, equity: publishedEquity, realizedPnl,
        dailyPnl: publishedDailyPnl, lastTradeAt, protection: paperProtection,
        ...(opening ? { dailyOpening: { ...opening, beforeRiskPnl: dailyRisk.dailyPnl, publishedPnl: publishedDailyPnl } } : {}),
      }, evaluated);
    }
    if (evaluated !== null) previousIndicators = evaluated;
    if (step) {
      const pending = pendingOrders[0];
      if (!abc || !dailyRiskWindow || !previousMark || !previousIndicators ||
          pendingOrders.length > 1 || pending?.at === "OPEN") {
        return err({ code: "INVALID_BACKTEST_CONFIG" });
      }
      return ok({
        version: 1 as const, runId: config.runId, productId: config.productId,
        arm: abc.arm, configHash: abc.configHash, closeAt: decisionAt,
        revision: (prior?.revision ?? 0) + 1, portfolio, previousIndicators,
        lastTradeAt, realizedPnl, fees: trades.reduce((sum, trade) => sum + trade.fill.fee, prior?.fees ?? 0),
        dailyRiskWindow, lastDailyPnl, previousMark, pending: pending?.passive.intent ?? null,
        protection: paperProtection, enteredAt: paperPositionEnteredAt,
      });
    }
  }

  for (const pending of pendingOrders) {
    if (pending.at === "CLOSE") passiveJournal.push(passiveEntry(pending.passive, "PENDING"));
  }
  const diagnostics = summarizeBacktestDiagnostics(
    signalDiagnosticObservations,
    allocationDiagnosticObservations,
  );
  if (!diagnostics.ok) {
    return err({ code: "DIAGNOSTICS_FAILURE", cause: diagnostics.error });
  }
  const diagnosticSamples =
    options?.includeDiagnosticSamples === true
      ? extractBacktestDiagnosticSamples(signalDiagnosticObservations)
      : null;
  if (diagnosticSamples !== null && !diagnosticSamples.ok) {
    return err({
      code: "DIAGNOSTICS_FAILURE",
      cause: diagnosticSamples.error,
    });
  }
  const regimeGating: RegimeGatingSummary | null =
    regimeActor === null
      ? null
      : Object.freeze({
          policy: regimePolicy as RegimeFilterPolicy,
          finalRegime: regimeActor.getSnapshot().context.regime ?? null,
          observationsFed: regimeCounters.observationsFed,
          signalsPassed: regimeCounters.signalsPassed,
          signalsFiltered: regimeCounters.signalsFiltered,
          deniedByStrategy: Object.freeze(
            Object.fromEntries(deniedByStrategy),
          ),
          passedByRegime: Object.freeze({ ...passedByRegime }),
          deniedByRegime: Object.freeze({ ...deniedByRegime }),
        });
  if (regimeActor !== null && regimeActor.getSnapshot().status !== "done") {
    regimeActor.send({ type: "STOP_REQUESTED", reason: "SESSION_END" });
  }
  const metrics = calculateMetrics(
    equityCurve,
    trades,
    config.initialCapital,
    portfolio.positionQuantity,
  );
  return ok(
    Object.freeze({
      runId: config.runId,
      ...(passiveExecution === undefined ? {} : {
        passiveExecution: Object.freeze({
          convention: passiveExecution, orders: Object.freeze(passiveJournal),
        }),
      }),
      trades: Object.freeze(trades),
      equityCurve: Object.freeze(equityCurve),
      metrics,
      finalPortfolio: Object.freeze({ ...portfolio }),
      processedCandles: validated.value.length,
      fundingPaid,
      protectiveExits: Object.freeze(protectiveExits),
      diagnostics: diagnostics.value,
      diagnosticSamples:
        diagnosticSamples === null ? null : diagnosticSamples.value,
      regimeGating,
    }),
  );
}
