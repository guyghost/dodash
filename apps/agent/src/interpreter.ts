import { allocateSignals, type AllocationDecision } from "@dodash/allocator";
import {
  computeIndicators,
  FUNDING_AVG_PERIOD,
} from "@dodash/indicators-prolog";
import { checkRisk } from "@dodash/risk";
import { FUNDING_TREND_STRATEGY_ID } from "@dodash/strategies";
import {
  computePaperRiskBasedAllocationBounds,
  decisionCandlePnl,
  evaluatePaperOpenPositionExit,
  filterPaperEntrySignals,
  resolvePaperBreakoutRegime,
  planCycleWake,
  planMarketRetry,
  planTargetExposure,
  resolveDailyRiskWindow,
  resolveEffectivePaperProtectionOptions,
  resolveEffectivePaperProtectionRisk,
  resolvePaperPassiveBook,
  resolvePaperPositionProtection,
  resolvePassiveReservation,
  resolveRiskEvaluationTimestamp,
  resolveSpotPermission,
  targetExposureRiskGate,
  type PaperSignalPolicyConfig,
  type TradingCycleEvent,
  type WorkflowError,
  type WorkflowErrorCode,
  type WorkflowPhase,
} from "@dodash/models";
import {
  createClientOrderId,
  createOrderIntent,
  createSignal,
  err,
  ok,
  type Candle,
  type OrderIntent,
  type Result,
  type Signal,
  type Timeframe,
} from "@dodash/domain";

import { createTradingMachineSession } from "./machine-session.js";
import { createConfiguredStrategyRegistry } from "./strategy-registry.js";
import type {
  CycleArtifacts,
  ExecutionAuthorization,
  PaperSettlement,
  RunTradingCycleInput,
  RunTradingCycleResult,
} from "./types.js";

const MAX_INTERPRETER_STEPS = 64;

const timeframeMilliseconds: Readonly<Record<Timeframe, number>> = Object.freeze({
  ONE_MINUTE: 60_000,
  FIVE_MINUTE: 300_000,
  FIFTEEN_MINUTE: 900_000,
  ONE_HOUR: 3_600_000,
  SIX_HOUR: 21_600_000,
  ONE_DAY: 86_400_000,
});

const workflowError = (
  phase: WorkflowPhase,
  code: WorkflowErrorCode,
  retryable = false,
): WorkflowError => ({ phase, code, retryable });

const missingArtifact = (phase: WorkflowPhase): WorkflowError => {
  const code: WorkflowErrorCode =
    phase === "indicators"
      ? "INVALID_INDICATORS"
      : phase === "strategies"
        ? "STRATEGY_FAILURE"
        : phase === "allocation"
          ? "ALLOCATION_FAILURE"
          : phase === "risk"
            ? "RISK_FAILURE"
            : phase === "order-intent"
              ? "ORDER_INTENT_FAILURE"
              : phase === "authorization"
                ? "AUTHENTICATION_FAILURE"
                : phase === "reconciliation"
                  ? "RECONCILIATION_FAILURE"
                  : "PERSISTENCE_FAILURE";
  return workflowError(phase, code);
};

/**
 * Couture funding (models/funding-rate-strategy.md §3) : double porte
 * (mode perp ∧ funding-trend configuré ∧ effet câblé) puis
 * pré-validation fail-closed — toute forme hors contrat est traitée
 * comme une indisponibilité (null), jamais un échec de cycle pour un
 * input optionnel (C3). Une indisponibilité attendue est télémétrée.
 */
const resolveFundingInput = async (
  input: RunTradingCycleInput,
  candles: readonly Candle[],
): Promise<{ readonly rates: readonly number[]; readonly avgPeriod: number } | undefined> => {
  const { configuration, effects } = input;
  if (
    configuration.executionMode !== "perp" ||
    !configuration.strategyIds.includes(FUNDING_TREND_STRATEGY_ID) ||
    effects.fetchFundingData === undefined
  ) {
    return undefined;
  }
  const rates = await effects.fetchFundingData(configuration, candles);
  const valid =
    rates !== null &&
    rates.length >= 1 &&
    rates.length <= candles.length &&
    rates.every((rate) => Number.isFinite(rate));
  if (!valid) {
    console.warn(JSON.stringify({ event: "funding_data_unavailable" }));
    return undefined;
  }
  return { rates, avgPeriod: FUNDING_AVG_PERIOD };
};

export const runTradingCycle = async (
  input: RunTradingCycleInput,
): Promise<RunTradingCycleResult> => {
  const session = input.session ?? createTradingMachineSession(
    {
      agentId: input.agentId,
      strategyIds: input.configuration.strategyIds,
      maxMarketStalenessMs: input.configuration.maxMarketStalenessMs,
    },
    input.machine,
  );
  const registry = createConfiguredStrategyRegistry(input.configuration);
  let artifacts = input.artifacts;
  let previousIndicators = input.previousIndicators;
  let portfolio = input.portfolio;
  let lastTradeAt = input.lastTradeAt;
  let authorization: ExecutionAuthorization | undefined;
  let alarmTriggered = false;
  const wake = planCycleWake(input.machine.value, input.triggerAlarm);
  let dailyRiskWindow = input.dailyRiskWindow ?? null;
  let dailyPnl = input.dailyPnl;
  let accountEquity: number | null = null;
  let otherExposureNotional = 0;

  // models/daily-risk.md §3 : en paper, la fenêtre journalière est résolue par
  // le runtime sur le mark daté ; les réconciliations paper (équité au coût)
  // ne la ré-ancrent jamais. Live et perp gardent leur ancrage réel.
  const isPaperExecution = input.configuration.executionMode === "paper";
  const deferredPaper = isPaperExecution &&
    input.configuration.passiveExecution === "NEXT_PRIMARY_CLOSE";
  const initialArtifacts: CycleArtifacts = Object.freeze({
    cycleId: input.cycleId,
    triggeredAt: input.triggeredAt,
    ...(deferredPaper ? { passiveExecution: "NEXT_PRIMARY_CLOSE" as const } : {}),
  });
  const stratOpts = input.configuration.strategyOptions;
  const runtimePaperPolicy: Partial<PaperSignalPolicyConfig> | undefined =
    isPaperExecution &&
    (stratOpts?.atrAdaptiveMode !== undefined ||
      stratOpts?.riskBudgetEquityRatio !== undefined)
      ? Object.freeze({
          ...(stratOpts.atrAdaptiveMode === undefined
            ? {}
            : { atrAdaptiveMode: stratOpts.atrAdaptiveMode }),
          ...(stratOpts.riskBudgetEquityRatio === undefined
            ? {}
            : { riskBudgetEquityRatio: stratOpts.riskBudgetEquityRatio }),
        })
      : undefined;
  const runtimeProtectionOptions = resolveEffectivePaperProtectionOptions(
    runtimePaperPolicy,
  );

  const anchorReconciledDailyRisk = (observedAt: number, equity: number): void => {
    if (input.configuration.executionMode === "paper") return;
    const dailyRisk = resolveDailyRiskWindow(dailyRiskWindow, observedAt, equity);
    dailyRiskWindow = dailyRisk.window;
    dailyPnl = dailyRisk.dailyPnl;
  };

  // L'état de la machine et le checkpoint SQL survivent séparément.
  // Une ancienne intention ne doit jamais recréer une protection.
  const matchesPaperOrder = (cycle: CycleArtifacts): boolean =>
    input.configuration.executionMode !== "paper" ||
    (cycle.cycleId === session.context.cycleId &&
      cycle.triggeredAt === session.context.triggeredAt &&
      cycle.order?.clientOrderId === session.context.clientOrderId &&
      cycle.order?.productId === input.configuration.productId);

  const currentResult = (): RunTradingCycleResult => ({
    machine: session.record,
    artifacts,
    previousIndicators,
    portfolio,
    dailyRiskWindow,
    dailyPnl,
    accountEquity,
    otherExposureNotional,
  });

  const send = async (event: TradingCycleEvent, settlement?: PaperSettlement): Promise<void> => {
    session.send(event);
    await input.effects.persistMachine(session.record, settlement);
  };

  const checkpoint = async (
    next: CycleArtifacts,
    failureEvent: (error: WorkflowError) => TradingCycleEvent,
  ): Promise<boolean> => {
    artifacts = Object.freeze(next);
    const result = await input.effects.checkpoint(artifacts);
    if (result.ok) return true;
    await send(failureEvent(result.error));
    return false;
  };

  try {
    for (let step = 0; step < MAX_INTERPRETER_STEPS; step += 1) {
      switch (session.phase) {
        case "stopped":
        case "failed":
        case "halted":
          return currentResult();

        case "waiting":
          if (!wake.triggerAlarm || alarmTriggered) {
            return currentResult();
          }
          artifacts = initialArtifacts;
          await send({
            type: "ALARM_FIRED",
            cycleId: input.cycleId,
            triggeredAt: input.triggeredAt,
          });
          alarmTriggered = true;
          break;

        case "scheduling": {
          const result = await input.effects.ensureSchedule(
            input.configuration.intervalSeconds,
          );
          await send(
            result.ok
              ? { type: "SCHEDULE_SUCCEEDED", nextWakeAt: result.value.nextWakeAt }
              : { type: "SCHEDULE_FAILED", error: result.error },
          );
          break;
        }

        case "retryingMarketData": {
          // models/market-retry-schedule.md §3 : aucun refetch immédiat. Le
          // planificateur pur fixe l'échéance ; elle est persistée avant
          // l'alarme ; RETRY_TIMER_ELAPSED n'est émis qu'à échéance atteinte.
          const now = (input.now ?? Date.now)();
          const context = session.context;
          const checkpointed = artifacts?.marketRetry;
          if (
            checkpointed === undefined ||
            checkpointed.attempt !== context.attempts.marketData
          ) {
            // `attempts.marketData` est déjà incrémenté par la machine :
            // le retry planifié porte l'index 0-based `attempts − 1`.
            const plan = planMarketRetry({
              attempt: Math.max(0, context.attempts.marketData - 1),
              retryLimit: context.retryLimits.marketData,
              retryable: context.lastError?.retryable ?? true,
              retryAfterMs: context.lastError?.retryAfterMs ?? null,
              now,
              triggeredAt: artifacts?.triggeredAt ?? input.triggeredAt,
              timeframeMs: timeframeMilliseconds[input.configuration.timeframe],
              maxMarketStalenessMs: input.configuration.maxMarketStalenessMs,
            });
            if (plan.kind === "exhausted") {
              await send({ type: "RETRY_TIMER_ELAPSED" });
              break;
            }
            const current = artifacts ?? initialArtifacts;
            const next = Object.freeze({
              ...current,
              marketRetry: {
                // `attempt` = tentatives déjà consommées, pour rejouer
                // l'identité `checkpointed.attempt === attempts.marketData`.
                attempt: context.attempts.marketData,
                nextRetryAt: plan.nextRetryAt,
                deadlineAt: plan.deadlineAt,
                errorCode: context.lastError?.code ?? null,
              },
            });
            // Persistance avant programmation (§3). Un échec de checkpoint
            // laisse le cycle en attente : le prochain réveil rejouera la
            // planification ; aucun événement n'est envoyé à la machine.
            const persisted = await input.effects.checkpoint(next);
            if (!persisted.ok) return currentResult();
            artifacts = next;
            await input.effects.scheduleRetry?.(plan.nextRetryAt, plan.attempt);
            return currentResult();
          }
          if (now < checkpointed.nextRetryAt) return currentResult();
          await send({ type: "RETRY_TIMER_ELAPSED" });
          break;
        }

        case "retryingSchedule":
        case "retryingAuthorization":
        case "retryingExecution":
        case "retryingReconciliation":
        case "retryingAccountReconciliation":
        case "retryingPersistence":
          await send({ type: "RETRY_TIMER_ELAPSED" });
          break;

        case "reconcilingAccount": {
          const result = await input.effects.reconcileAccount(
            portfolio,
            artifacts?.triggeredAt ?? input.triggeredAt,
          );
          if (!result.ok) {
            await send({
              type: "ACCOUNT_RECONCILIATION_FAILED",
              error: result.error,
            });
            break;
          }
          portfolio = result.value.portfolio;
          accountEquity = result.value.accountEquity;
          otherExposureNotional = result.value.otherExposureNotional;
          anchorReconciledDailyRisk(result.value.observedAt, result.value.accountEquity);
          await send({
            type: "ACCOUNT_RECONCILED",
            snapshotId: result.value.snapshotId,
          });
          break;
        }

        case "fetchingMarketData": {
          const result = await input.effects.fetchMarketData(
            input.configuration,
            artifacts?.triggeredAt ?? input.triggeredAt,
          );
          if (!result.ok) {
            await send({ type: "MARKET_DATA_FAILED", error: result.error });
            break;
          }
          const current = artifacts ?? initialArtifacts;
          const market = result.value;
          let next: CycleArtifacts = Object.freeze({ ...current, market });
          let reduction: OrderIntent | undefined;
          if (deferredPaper) {
            // Le parent est réglé même si la nouvelle clôture est périmée ou déjà vue.
            const settle = input.effects.settlePassiveBeforeDecision;
            if (settle === undefined) {
              await send({ type: "MARKET_DATA_FAILED", error: missingArtifact("persistence") });
              break;
            }
            const settled = await settle(next, (input.now ?? Date.now)());
            if (!settled.ok) {
              await send({ type: "MARKET_DATA_FAILED", error: settled.error });
              break;
            }
            if (settled.value.kind === "WAIT") {
              await send({ type: "PASSIVE_WAIT" });
              break;
            }
            const ready = settled.value;
            portfolio = ready.portfolio;
            lastTradeAt = ready.lastTradeAt;
            dailyRiskWindow = ready.dailyRiskWindow;
            dailyPnl = ready.dailyPnl;
            accountEquity = portfolio.cash + portfolio.positionQuantity * portfolio.averagePrice;
            await send({ type: "PAPER_PROTECTION_UPDATED", protection: ready.paperProtection });
            next = Object.freeze({ ...next, paperProtection: ready.paperProtection });
            reduction = ready.reduction;
            if (reduction !== undefined) {
              const held = portfolio.positionQuantity;
              if (
                reduction.productId !== input.configuration.productId ||
                reduction.type !== "MARKET" || reduction.limitPrice !== null ||
                reduction.side !== (held > 0 ? "SELL" : "BUY") ||
                !(reduction.quantity > 0 && reduction.quantity <= Math.abs(held))
              ) {
                await send({ type: "MARKET_DATA_FAILED", error: missingArtifact("order-intent") });
                break;
              }
              next = Object.freeze({
                ...next,
                order: reduction,
                allocation: {
                  decisionId: reduction.decisionId,
                  outcome: "ALLOCATED" as const,
                  orders: [reduction],
                  netQuantities: {
                    [reduction.productId]: reduction.side === "BUY" ? reduction.quantity : -reduction.quantity,
                  },
                },
              });
            }
          }
          if (!(await checkpoint(next, (error) => ({ type: "MARKET_DATA_FAILED", error })))) break;
          const last = market.candles.at(-1);
          if (last === undefined) {
            await send({
              type: "MARKET_DATA_FAILED",
              error: workflowError("market-data", "INVALID_RESPONSE"),
            });
            break;
          }
          const snapshot = {
            snapshotId: `market:${market.productId}:${last.start}:${market.candles.length}`,
            candleClosedAt: last.start + timeframeMilliseconds[market.timeframe],
            evaluatedAt: (input.now ?? Date.now)(),
          };
          await send(reduction === undefined
            ? { type: "MARKET_DATA_READY", ...snapshot }
            : { type: "PRIOR_STOP_REQUIRED", decisionId: reduction.decisionId, ...snapshot });
          break;
        }

        case "computingIndicators": {
          if (artifacts?.market === undefined) {
            await send({ type: "INDICATORS_FAILED", error: missingArtifact("indicators") });
            break;
          }
          const fundingInput = await resolveFundingInput(
            input,
            artifacts.market.candles,
          );
          const result = await computeIndicators(
            artifacts.market.candles,
            input.configuration.indicators,
            undefined,
            fundingInput,
          );
          if (!result.ok) {
            await send({
              type: "INDICATORS_FAILED",
              error: workflowError("indicators", "INVALID_INDICATORS"),
            });
            break;
          }
          const next = Object.freeze({ ...artifacts, indicators: result.value });
          if (
            !(await checkpoint(next, (error) => ({
              type: "INDICATORS_FAILED",
              error,
            })))
          ) {
            break;
          }
          await send({ type: "INDICATORS_COMPUTED", indicatorsId: result.value.snapshotId });
          break;
        }

        case "evaluatingStrategies": {
          if (artifacts?.market === undefined || artifacts.indicators === undefined) {
            await send({ type: "STRATEGIES_FAILED", error: missingArtifact("strategies") });
            break;
          }
          const result = registry.evaluateAll({
            productId: input.configuration.productId,
            candles: artifacts.market.candles,
            indicators: artifacts.indicators,
            previousIndicators,
            positionSide:
              portfolio.positionQuantity > 0
                ? "LONG"
                : portfolio.positionQuantity < 0
                  ? "SHORT"
                  : "FLAT",
          });
          if (!result.ok) {
            await send({
              type: "STRATEGIES_FAILED",
              error: workflowError("strategies", "STRATEGY_FAILURE"),
            });
            break;
          }
          const next = Object.freeze({ ...artifacts, signals: result.value });
          if (
            !(await checkpoint(next, (error) => ({
              type: "STRATEGIES_FAILED",
              error,
            })))
          ) {
            break;
          }
          await send({
            type: "STRATEGIES_EVALUATED",
            signalsId: `signals:${artifacts.cycleId}`,
          });
          break;
        }

        case "allocating": {
          const last = artifacts?.market?.candles.at(-1);
          if (artifacts?.signals === undefined || last === undefined) {
            await send({ type: "ALLOCATION_FAILED", error: missingArtifact("allocation") });
            break;
          }
          const signals = artifacts.signals;
          const decisionId = `decision:${artifacts.cycleId}`;
          // Politique P7 (models/target-exposure.md §4) : l'ordre vient de la
          // décision d'exposition cible, pas de l'allocateur — qui plafonne
          // aussi les ventes par le cash et bloquerait toute réduction.
          const policy = input.configuration.sizingPolicy;
          let forceMarketExecution = false;
          const result =
            policy.type === "TARGET_EXPOSURE"
              ? targetExposureAllocation({
                  agentId: input.agentId,
                  cycleId: artifacts.cycleId,
                  decisionId,
                  productId: input.configuration.productId,
                  candles: artifacts.market?.candles ?? [],
                  positionQuantity: portfolio.positionQuantity,
                  cash: portfolio.cash,
                  feeBps: input.configuration.broker.feeBps,
                  slippageBps: input.configuration.broker.slippageBps,
                  ...(policy.costAwareRebalance === undefined
                    ? {}
                    : { costAwareRebalance: policy.costAwareRebalance }),
                  ...(policy.costMultiple === undefined
                    ? {}
                    : { costMultiple: policy.costMultiple }),
                  ...(policy.minCostEdgeMultiple === undefined
                    ? {}
                    : { minCostEdgeMultiple: policy.minCostEdgeMultiple }),
                })
              : await (async () => {
                  const needsBook =
                    input.configuration.executionStyle === "LIMIT_PASSIVE" ||
                    input.configuration.maxSpreadBps !== undefined;
                  const fetchedBook =
                    needsBook && input.effects.fetchOrderBook !== undefined
                      ? await input.effects.fetchOrderBook(input.configuration)
                      : null;
                  const book = resolvePaperPassiveBook({
                    fetchedBook,
                    executionMode: input.configuration.executionMode,
                    ...(input.configuration.executionStyle === undefined
                      ? {}
                      : { executionStyle: input.configuration.executionStyle }),
                    lastClose: last.close,
                  });
                  const positionAware =
                    input.configuration.strategyOptions?.positionAware === true;
                  let effectiveSignals: readonly Signal[] = signals;
                  let wickTakeProfitPrice: number | null = null;
                  const allowPaperShort =
                    input.configuration.executionMode === "paper" && positionAware;
                  const candleDurationMs =
                    timeframeMilliseconds[input.configuration.timeframe];
                  const effectivePaperProtectionRisk =
                    resolveEffectivePaperProtectionRisk(
                      candleDurationMs,
                      input.configuration.risk,
                      runtimePaperPolicy,
                    );
                  const priorPaperProtection = session.context.paperProtection ?? null;
                  // Une réduction partielle avance le délai de réentrée, pas l'ancre du stop.
                  const enteredAt = deferredPaper && priorPaperProtection !== null
                    ? priorPaperProtection.enteredAt
                    : lastTradeAt;
                  const protection = allowPaperShort
                    ? resolvePaperPositionProtection(priorPaperProtection, {
                        positionQuantity: portfolio.positionQuantity,
                        averagePrice: portfolio.averagePrice,
                        enteredAt,
                        candles: artifacts.market?.candles ?? [],
                        timeframeMs: candleDurationMs,
                        ...(artifacts.indicators?.atr === undefined ? {} : { atr: artifacts.indicators.atr }),
                        risk: effectivePaperProtectionRisk,
                        ...(runtimeProtectionOptions === undefined
                          ? {}
                          : { options: runtimeProtectionOptions }),
                      })
                    : null;
                  const samePositionPriorStop =
                    priorPaperProtection !== null &&
                    protection !== null &&
                    priorPaperProtection.side === protection.side &&
                    priorPaperProtection.averagePrice === protection.averagePrice &&
                    priorPaperProtection.enteredAt === protection.enteredAt
                      ? priorPaperProtection.stopLossPrice
                      : undefined;
                  if (allowPaperShort) {
                    await send({ type: "PAPER_PROTECTION_UPDATED", protection });
                    if (artifacts !== null) artifacts = Object.freeze({ ...artifacts, paperProtection: protection });
                  }
                  if (
                    allowPaperShort &&
                    portfolio.positionQuantity !== 0 &&
                    portfolio.averagePrice > 0 &&
                    protection !== null
                  ) {
                    const exitDecision = evaluatePaperOpenPositionExit({
                      productId: input.configuration.productId,
                      timeframeMs: candleDurationMs,
                      positionQuantity: portfolio.positionQuantity,
                      averagePrice: portfolio.averagePrice,
                      enteredAt,
                      lastCandle: last,
                      protection,
                      ...(samePositionPriorStop === undefined
                        ? {}
                        : { wickStopLossPrice: samePositionPriorStop }),
                      indicators: artifacts?.indicators ?? null,
                      leaderIndicators: input.leaderIndicators ?? null,
                      signals,
                      ...(runtimePaperPolicy === undefined
                        ? {}
                        : { policy: runtimePaperPolicy }),
                    });
                    if (exitDecision.kind === "EXIT") {
                      const exitSignal = createSignal({
                        strategyId:
                          input.configuration.strategyIds[0] ?? "rsi-reversion",
                        productId: input.configuration.productId,
                        side: exitDecision.side,
                        confidence: 1,
                        suggestedSize: exitDecision.quantity,
                        reasonCode: exitDecision.reasonCode,
                      });
                      if (exitSignal.ok) {
                        effectiveSignals = Object.freeze([exitSignal.value]);
                        forceMarketExecution = exitDecision.forceMarketExecution;
                        wickTakeProfitPrice = exitDecision.wickTakeProfitPrice;
                      }
                    } else {
                      effectiveSignals = exitDecision.signals;
                    }
                  } else if (
                    allowPaperShort &&
                    portfolio.positionQuantity === 0 &&
                    artifacts?.indicators !== undefined
                  ) {
                    const scaledEntries = filterPaperEntrySignals({
                      productId: input.configuration.productId,
                      timeframeMs: candleDurationMs,
                      triggeredAt: deferredPaper ? last.start + candleDurationMs : artifacts.triggeredAt,
                      lastTradeAt,
                      riskCooldownMs: input.configuration.risk.cooldownMs,
                      candles: artifacts.market?.candles ?? [],
                      indicators: artifacts.indicators,
                      previousIndicators,
                      leaderIndicators: input.leaderIndicators ?? null,
                      signals,
                      ...(runtimePaperPolicy === undefined
                        ? {}
                        : { policy: runtimePaperPolicy }),
                    });
                    const adjusted: Signal[] = [];
                    for (const {
                      signal: sig,
                      sizeMultiplier,
                      confidenceOverride,
                    } of scaledEntries) {
                      const experiment = input.breakoutDiagnostic;
                      if (experiment && sig.side !== "HOLD" && resolvePaperBreakoutRegime({
                        mode: experiment.mode,
                        strategyId: sig.strategyId,
                        side: sig.side,
                        positionSide: "FLAT",
                        timeframeMs: candleDurationMs,
                        indicators: artifacts.indicators,
                      }) === "SKIP_BREAKOUT") {
                        experiment.record(sig.productId, last.start + candleDurationMs, sig.side);
                        continue;
                      }
                      if (
                        sizeMultiplier === 1 &&
                        confidenceOverride === undefined
                      ) {
                        adjusted.push(sig);
                      } else {
                        const scaled = createSignal({
                          strategyId: sig.strategyId,
                          productId: sig.productId,
                          side: sig.side,
                          confidence: confidenceOverride ?? sig.confidence,
                          suggestedSize: sig.suggestedSize * sizeMultiplier,
                          reasonCode: sig.reasonCode,
                        });
                        if (scaled.ok) adjusted.push(scaled.value);
                      }
                    }
                    effectiveSignals = Object.freeze(adjusted);
                  }
                  const effectiveExecutionStyle = forceMarketExecution
                    ? ("MARKET" as const)
                    : input.configuration.executionStyle;
                  const effectiveBook = forceMarketExecution
                    ? null
                    : wickTakeProfitPrice !== null
                      ? Object.freeze({
                          bestBid: wickTakeProfitPrice,
                          bestAsk: wickTakeProfitPrice,
                          spreadBps: 0,
                        })
                      : book;
                  const { freeCollateral, effectiveMaxDecisionNotional } =
                    computePaperRiskBasedAllocationBounds({
                      allowPaperShort,
                      riskBudgetSizing:
                        allowPaperShort ||
                        (isPaperExecution &&
                          runtimePaperPolicy?.riskBudgetEquityRatio !== undefined),
                      cash: portfolio.cash,
                      positionQuantity: portfolio.positionQuantity,
                      lastClose: last.close,
                      maxDecisionNotional:
                        input.configuration.maxDecisionNotional,
                      ...(artifacts?.indicators?.atr === undefined
                        ? {}
                        : { atr: artifacts.indicators.atr }),
                      risk: input.configuration.risk,
                      ...(runtimePaperPolicy === undefined
                        ? {}
                        : { policy: runtimePaperPolicy }),
                    });
                  return allocateSignals({
                    agentId: input.agentId,
                    cycleId: artifacts?.cycleId ?? input.cycleId,
                    decisionId,
                    signals: effectiveSignals,
                    marketPrices: { [input.configuration.productId]: last.close },
                    capitalAvailable: freeCollateral,
                    maxDecisionNotional: effectiveMaxDecisionNotional,
                    minNetQuantity: input.configuration.minNetQuantity,
                    ...(effectiveExecutionStyle === undefined
                      ? {}
                      : { executionStyle: effectiveExecutionStyle }),
                    ...(input.configuration.maxSpreadBps === undefined
                      ? {}
                      : { maxSpreadBps: input.configuration.maxSpreadBps }),
                    ...(effectiveBook === null
                      ? {}
                      : { orderBooks: { [input.configuration.productId]: effectiveBook } }),
                    ...(positionAware
                      ? {
                          positionQuantities: {
                            [input.configuration.productId]:
                              portfolio.positionQuantity,
                          },
                          closeFullPositionOnSell: true,
                          ...(allowPaperShort
                            ? { allowShort: true, combineMode: "MAX" as const }
                            : {}),
                        }
                      : {}),
                  });
                })();
          if (!result.ok) {
            await send({
              type: "ALLOCATION_FAILED",
              error: workflowError("allocation", "ALLOCATION_FAILURE"),
            });
            break;
          }
          let allocation = result.value;
          let order = allocation.orders.at(0);
          if (deferredPaper && order !== undefined && !forceMarketExecution) {
            // Le repli MARKET de l'allocateur n'est jamais une limite admissible.
            if (order.type !== "LIMIT" || order.limitPrice === null ||
                !Number.isFinite(order.limitPrice) || order.limitPrice <= 0) {
              await send({ type: "ALLOCATION_FAILED", error: missingArtifact("allocation") });
              break;
            }
            if (input.configuration.strategyOptions?.positionAware !== true) {
              // Même cap que le rejeu spot : prix limite, frais maker, aucun slippage.
              const broker = input.configuration.broker;
              const fee = (broker.makerFeeBps ?? broker.feeBps) / 10_000;
              const quantity = order.side === "BUY"
                ? Math.min(order.quantity, portfolio.cash / (order.limitPrice * (1 + fee)))
                : order.quantity;
              const permission = resolveSpotPermission(order.side, quantity, portfolio.positionQuantity);
              order = quantity > input.configuration.minNetQuantity &&
                permission.ok && permission.value.status === "EXECUTABLE"
                ? Object.freeze({ ...order, quantity })
                : undefined;
              allocation = Object.freeze({
                ...allocation,
                outcome: order === undefined ? "NO_ACTION" : "ALLOCATED",
                orders: Object.freeze(order === undefined ? [] : [order]),
              });
            }
          }
          const next = Object.freeze({
            ...artifacts,
            allocation,
            ...(order === undefined ? {} : { order }),
          });
          if (
            !(await checkpoint(next, (error) => ({
              type: "ALLOCATION_FAILED",
              error,
            })))
          ) {
            break;
          }
          await send({
            type: "ALLOCATION_COMPLETED",
            decisionId,
            orderCount: allocation.orders.length,
          });
          break;
        }

        case "checkingRisk": {
          const current = artifacts;
          const order = current?.order;
          const price = current?.market?.candles.at(-1)?.close;
          if (current === null || order === undefined || price === undefined) {
            await send({ type: "RISK_FAILED", error: missingArtifact("risk") });
            break;
          }
          // Porte de risque P7 (models/target-exposure.md §4, INV-T7) : une
          // réduction n'est bloquée ni par la perte journalière ni par
          // l'admission portefeuille ; un achat est soumis à la pire perte
          // entre la fenêtre du runtime (non encore valorisée sur la bougie
          // de décision en paper) et la variation du créneau sur cette bougie.
          const targetExposureGate =
            input.configuration.sizingPolicy.type === "TARGET_EXPOSURE"
              ? targetExposureRiskGate(
                  order.side,
                  dailyPnl,
                  decisionCandlePnl(current.market?.candles ?? [], portfolio.positionQuantity),
                )
              : null;
          const atr = current.indicators?.atr;
          const allowPaperShortRisk =
            input.configuration.executionMode === "paper" &&
            input.configuration.strategyOptions?.positionAware === true;
          const limit = deferredPaper && order.type === "LIMIT" ? order.limitPrice : null;
          const decisionAt = session.context.marketAdmission?.candleClosedAt ?? current.triggeredAt;
          const result = checkRisk(
            order,
            {
              marketPrice: limit === null ? price : Math.max(price, limit),
              currentPositionQuantity: portfolio.positionQuantity,
              otherExposureNotional,
              dailyPnl: targetExposureGate?.dailyPnlForRisk ?? dailyPnl,
              lastTradeAt,
              now: deferredPaper
                ? resolveRiskEvaluationTimestamp(decisionAt, lastTradeAt)
                : current.triggeredAt,
              killSwitchActive: session.context.shutdownMode === "kill-switch",
              ...(atr !== undefined && Number.isFinite(atr) && atr > 0 ? { atr } : {}),
            },
            allowPaperShortRisk
              ? { ...input.configuration.risk, allowShort: true }
              : input.configuration.risk,
          );
          if (!result.ok) {
            await send({ type: "RISK_FAILED", error: workflowError("risk", "RISK_FAILURE") });
            break;
          }
          // Couture portefeuille (models/multi-product-portfolio.md §9.3) :
          // après un checkRisk local approuvé, l'interpréteur du produit
          // propose l'exposition projetée à l'orchestrateur du §5 et ne
          // poursuit (RISK_APPROVED) que sur décision `approved` (INV-P5).
          // Sans couture câblée (mono-produit), comportement strictement
          // identique (C2). Un refus consolidé ne checkpointe jamais un
          // risque approuvé (C3) et se consolide en RISK_REJECTED produit.
          if (
            result.value.status === "APPROVED" &&
            input.effects.proposePortfolioRisk !== undefined &&
            targetExposureGate?.portfolioAdmission !== false
          ) {
            const rawProjected =
              portfolio.positionQuantity +
              (order.side === "BUY" ? order.quantity : -order.quantity);
            const reservation = limit === null ? undefined : resolvePassiveReservation({
              currentQuantity: portfolio.positionQuantity,
              projectedQuantity: rawProjected,
              mark: price,
              limitPrice: limit,
            });
            if (reservation === null) {
              await send({ type: "RISK_FAILED", error: missingArtifact("risk") });
              break;
            }
            const admission = await input.effects.proposePortfolioRisk(
              input.configuration.productId,
              reservation?.contribution ?? result.value.projectedPositionNotional,
              {
                currentQuantity: portfolio.positionQuantity,
                projectedQuantity: Math.abs(rawProjected) <= 1e-12 ? 0 : rawProjected,
              },
            );
            if (!admission.approved) {
              await send({ type: "RISK_REJECTED" });
              break;
            }
          }
          const next = Object.freeze({ ...current, risk: result.value });
          if (
            !(await checkpoint(next, (error) => ({
              type: "RISK_FAILED",
              error,
            })))
          ) {
            break;
          }
          await send({
            type: result.value.status === "APPROVED" ? "RISK_APPROVED" : "RISK_REJECTED",
          });
          break;
        }

        case "persistingOrderIntent": {
          if (artifacts?.order === undefined) {
            await send({
              type: "ORDER_INTENT_FAILED",
              error: missingArtifact("order-intent"),
            });
            break;
          }
          const result = await input.effects.persistOrderIntent(
            artifacts.cycleId,
            artifacts.order,
          );
          await send(
            result.ok
              ? {
                  type: "ORDER_INTENT_PERSISTED",
                  clientOrderId: artifacts.order.clientOrderId,
                }
              : { type: "ORDER_INTENT_FAILED", error: result.error },
          );
          break;
        }

        case "authorizing": {
          if (artifacts?.order === undefined) {
            await send({
              type: "AUTHORIZATION_FAILED",
              error: missingArtifact("authorization"),
            });
            break;
          }
          const result = await input.effects.authorize(artifacts.order);
          if (result.ok) authorization = result.value;
          await send(
            result.ok
              ? {
                  type: "AUTHORIZATION_READY",
                  issuedAt: result.value.issuedAt,
                  expiresAt: result.value.expiresAt,
                }
              : { type: "AUTHORIZATION_FAILED", error: result.error },
          );
          break;
        }

        case "submittingOrder": {
          const current = artifacts;
          const order = current?.order;
          const risk = current?.risk;
          const price = current?.market?.candles.at(-1)?.close;
          if (
            current === null ||
            order === undefined ||
            risk?.status !== "APPROVED" ||
            price === undefined ||
            !matchesPaperOrder(current) ||
            authorization === undefined
          ) {
            await send({
              type: "ORDER_OUTCOME_UNKNOWN",
              error: workflowError("execution", "ORDER_OUTCOME_UNKNOWN", true),
            });
            break;
          }
          const result = await input.effects.submitOrder(
            order,
            risk,
            authorization,
            price,
            portfolio,
            current.triggeredAt,
            ...(deferredPaper ? [current] as const : []),
          );
          authorization = undefined;
          if (result.status === "LIMIT_ACCEPTED") {
            await send(deferredPaper && order.type === "LIMIT"
              ? { type: "LIMIT_ACCEPTED", clientOrderId: order.clientOrderId }
              : { type: "ORDER_OUTCOME_UNKNOWN", error: missingArtifact("reconciliation") });
          } else if (result.status === "CONFIRMED" && deferredPaper && order.type === "LIMIT") {
            // Seul le règlement du parent peut confirmer une limite différée à T+D.
            await send({ type: "ORDER_OUTCOME_UNKNOWN", error: missingArtifact("reconciliation") });
          } else if (result.status === "CONFIRMED") {
            portfolio = result.portfolio;
            if (
              result.accountEquity !== undefined &&
              result.otherExposureNotional !== undefined &&
              result.observedAt !== undefined
            ) {
              accountEquity = result.accountEquity;
              otherExposureNotional = result.otherExposureNotional;
              anchorReconciledDailyRisk(result.observedAt, result.accountEquity);
            }
            const allowPaperProtection =
              input.configuration.executionMode === "paper" &&
              input.configuration.strategyOptions?.positionAware === true;
            const postFillProtectionRisk = resolveEffectivePaperProtectionRisk(
              timeframeMilliseconds[input.configuration.timeframe],
              input.configuration.risk,
              runtimePaperPolicy,
            );
            const postFillProtection = allowPaperProtection
              ? portfolio.positionQuantity !== 0 &&
                portfolio.averagePrice > 0 &&
                current.market !== undefined
                ? resolvePaperPositionProtection(null, {
                    positionQuantity: portfolio.positionQuantity,
                    averagePrice: portfolio.averagePrice,
                    enteredAt: current.triggeredAt,
                    candles: current.market.candles,
                    timeframeMs: timeframeMilliseconds[input.configuration.timeframe],
                    ...(current.indicators?.atr === undefined
                      ? {}
                      : { atr: current.indicators.atr }),
                    risk: postFillProtectionRisk,
                    ...(runtimeProtectionOptions === undefined
                      ? {}
                      : { options: runtimeProtectionOptions }),
                  })
                : null
              : undefined;
            if (allowPaperProtection) {
              await send({
                type: "PAPER_PROTECTION_UPDATED",
                protection: postFillProtection ?? null,
              });
            }
            const next = Object.freeze({
              ...current,
              ...(allowPaperProtection
                ? { paperProtection: postFillProtection ?? null }
                : {}),
              execution: {
                exchangeOrderId: result.exchangeOrderId,
                fill: result.fill,
                ...(result.protectiveOrderId === undefined
                  ? {}
                  : { protectiveOrderId: result.protectiveOrderId }),
              },
            });
            if (
              !(await checkpoint(next, (error) => ({
                type: "ORDER_OUTCOME_UNKNOWN",
                error,
              })))
            ) {
              break;
            }
            await send({
              type: "ORDER_CONFIRMED",
              exchangeOrderId: result.exchangeOrderId,
            });
          } else if (result.status === "REJECTED") {
            await send({ type: "ORDER_REJECTED", error: result.error });
          } else if (result.status === "NO_SELL_NEEDED") {
            portfolio = result.portfolio;
            accountEquity = result.accountEquity;
            otherExposureNotional = result.otherExposureNotional;
            anchorReconciledDailyRisk(result.observedAt, result.accountEquity);
            await send({ type: "ORDER_NO_LONGER_NEEDED" });
          } else if (result.status === "PROTECTION_FAILED") {
            portfolio = result.portfolio;
            accountEquity = result.accountEquity;
            otherExposureNotional = result.otherExposureNotional;
            anchorReconciledDailyRisk(result.observedAt, result.accountEquity);
            artifacts = Object.freeze({
              ...current,
              ...(result.exchangeOrderId === null
                ? {}
                : {
                    execution: {
                      exchangeOrderId: result.exchangeOrderId,
                      fill: result.fill,
                      ...(result.protectiveOrderId === undefined
                        ? {}
                        : { protectiveOrderId: result.protectiveOrderId }),
                    },
                  }),
            });
            await send({
              type: "ORDER_PROTECTION_FAILED",
              exchangeOrderId: result.exchangeOrderId,
              error: result.error,
            });
          } else if (result.status === "TERMINAL_FAILED") {
            if (result.exchangeOrderId !== null) {
              artifacts = Object.freeze({
                ...current,
                execution: {
                  exchangeOrderId: result.exchangeOrderId,
                  fill: result.fill,
                },
              });
            }
            await send({
              type: "ORDER_PROTECTION_FAILED",
              exchangeOrderId: result.exchangeOrderId,
              error: result.error,
            });
          } else {
            await send({ type: "ORDER_OUTCOME_UNKNOWN", error: result.error });
          }
          break;
        }

        case "reconcilingOrder": {
          if (
            artifacts?.order === undefined ||
            !matchesPaperOrder(artifacts) ||
            artifacts.risk?.status !== "APPROVED"
          ) {
            await send({
              type: "RECONCILIATION_FAILED",
              error: missingArtifact("reconciliation"),
            });
            break;
          }
          const result = await input.effects.reconcileOrder(
            artifacts.order,
            artifacts.risk,
            portfolio,
          );
          if (!result.ok) {
            await send({ type: "RECONCILIATION_FAILED", error: result.error });
            break;
          }
          if (result.value.status === "LIMIT_ACCEPTED") {
            await send(deferredPaper && artifacts.order.type === "LIMIT"
              ? { type: "LIMIT_ACCEPTED", clientOrderId: artifacts.order.clientOrderId }
              : { type: "RECONCILIATION_FAILED", error: missingArtifact("reconciliation") });
          } else if (result.value.status === "CONFIRMED" && deferredPaper && artifacts.order.type === "LIMIT") {
            await send({ type: "RECONCILIATION_FAILED", error: missingArtifact("reconciliation") });
          } else if (result.value.status === "CONFIRMED") {
            portfolio = result.value.portfolio;
            if (
              result.value.accountEquity !== undefined &&
              result.value.otherExposureNotional !== undefined &&
              result.value.observedAt !== undefined
            ) {
              accountEquity = result.value.accountEquity;
              otherExposureNotional = result.value.otherExposureNotional;
              anchorReconciledDailyRisk(result.value.observedAt, result.value.accountEquity);
            }
            const allowPaperProtection =
              input.configuration.executionMode === "paper" &&
              input.configuration.strategyOptions?.positionAware === true;
            const postFillProtectionRisk = resolveEffectivePaperProtectionRisk(
              timeframeMilliseconds[input.configuration.timeframe],
              input.configuration.risk,
              runtimePaperPolicy,
            );
            const postFillProtection = allowPaperProtection
              ? portfolio.positionQuantity !== 0 &&
                portfolio.averagePrice > 0 &&
                artifacts.market !== undefined
                ? resolvePaperPositionProtection(null, {
                    positionQuantity: portfolio.positionQuantity,
                    averagePrice: portfolio.averagePrice,
                    enteredAt: artifacts.triggeredAt,
                    candles: artifacts.market.candles,
                    timeframeMs:
                      timeframeMilliseconds[input.configuration.timeframe],
                    ...(artifacts.indicators?.atr === undefined
                      ? {}
                      : { atr: artifacts.indicators.atr }),
                    risk: postFillProtectionRisk,
                    ...(runtimeProtectionOptions === undefined
                      ? {}
                      : { options: runtimeProtectionOptions }),
                  })
                : null
              : undefined;
            if (allowPaperProtection) {
              await send({
                type: "PAPER_PROTECTION_UPDATED",
                protection: postFillProtection ?? null,
              });
            }
            const next = Object.freeze({
              ...artifacts,
              ...(allowPaperProtection
                ? { paperProtection: postFillProtection ?? null }
                : {}),
              execution: {
                exchangeOrderId: result.value.exchangeOrderId,
                fill: result.value.fill,
                ...(result.value.protectiveOrderId === undefined
                  ? {}
                  : { protectiveOrderId: result.value.protectiveOrderId }),
              },
            });
            if (
              !(await checkpoint(next, (error) => ({
                type: "RECONCILIATION_FAILED",
                error,
              })))
            ) {
              break;
            }
            await send({
              type: "ORDER_RECONCILED",
              exchangeOrderId: result.value.exchangeOrderId,
            });
          } else if (result.value.status === "REJECTED") {
            await send({ type: "ORDER_RECONCILED", exchangeOrderId: null });
          } else if (result.value.status === "NO_SELL_NEEDED") {
            portfolio = result.value.portfolio;
            accountEquity = result.value.accountEquity;
            otherExposureNotional = result.value.otherExposureNotional;
            anchorReconciledDailyRisk(result.value.observedAt, result.value.accountEquity);
            await send({ type: "ORDER_NO_LONGER_NEEDED" });
          } else if (result.value.status === "PROTECTION_FAILED") {
            portfolio = result.value.portfolio;
            accountEquity = result.value.accountEquity;
            otherExposureNotional = result.value.otherExposureNotional;
            anchorReconciledDailyRisk(result.value.observedAt, result.value.accountEquity);
            artifacts = Object.freeze({
              ...artifacts,
              ...(result.value.exchangeOrderId === null
                ? {}
                : {
                    execution: {
                      exchangeOrderId: result.value.exchangeOrderId,
                      fill: result.value.fill,
                      ...(result.value.protectiveOrderId === undefined
                        ? {}
                        : { protectiveOrderId: result.value.protectiveOrderId }),
                    },
                  }),
            });
            await send({
              type: "ORDER_PROTECTION_FAILED",
              exchangeOrderId: result.value.exchangeOrderId,
              error: result.value.error,
            });
          } else if (result.value.status === "TERMINAL_FAILED") {
            if (result.value.exchangeOrderId !== null) {
              artifacts = Object.freeze({
                ...artifacts,
                execution: {
                  exchangeOrderId: result.value.exchangeOrderId,
                  fill: result.value.fill,
                },
              });
            }
            await send({
              type: "ORDER_PROTECTION_FAILED",
              exchangeOrderId: result.value.exchangeOrderId,
              error: result.value.error,
            });
          } else {
            await send({
              type: "RECONCILIATION_FAILED",
              error: result.value.error,
            });
          }
          break;
        }

        case "cancelling": {
          const result = await input.effects.cancelCurrentEffect(
            session.context.shutdownMode,
          );
          await send(
            result.ok
              ? { type: "EFFECT_CANCELLED" }
              : { type: "EFFECT_CANCEL_FAILED", error: result.error },
          );
          break;
        }

        case "persisting": {
          const result = await input.effects.persistCycle(artifacts, session.record);
          if (artifacts?.indicators !== undefined) {
            previousIndicators = artifacts.indicators;
          }
          if (!result.ok) {
            await send({ type: "PERSIST_FAILED", error: result.error });
            break;
          }
          // Une reprise peut commencer ici avec le solde d'avant l'ordre.
          // Remplacer le book sans appliquer une seconde fois la variation.
          const settlement = result.value;
          if (settlement !== undefined) portfolio = settlement.portfolio;
          await send({ type: "PERSIST_SUCCEEDED" }, settlement);
          break;
        }

        default:
          throw new Error(`No effect mapping for trading phase ${session.phase}`);
      }
    }
    throw new Error("Trading interpreter exceeded its bounded step budget");
  } finally {
    if (input.session === undefined) session.stop();
  }
};

/**
 * Étape d'allocation de la politique P7 (models/target-exposure.md §3–§4) :
 * décision pure `planTargetExposure` traduite en au plus une intention
 * MARKET, avec le schéma d'identifiant de l'allocateur.
 */
const targetExposureAllocation = (input: {
  readonly agentId: string;
  readonly cycleId: string;
  readonly decisionId: string;
  readonly productId: Parameters<typeof createOrderIntent>[0]["productId"];
  readonly candles: readonly Candle[];
  readonly positionQuantity: number;
  readonly cash: number;
  readonly feeBps: number;
  readonly slippageBps: number;
  readonly costAwareRebalance?: boolean;
  readonly costMultiple?: number;
  readonly minCostEdgeMultiple?: number;
}): Result<AllocationDecision, unknown> => {
  const decision = planTargetExposure({
    candles: input.candles,
    positionQuantity: input.positionQuantity,
    cash: input.cash,
    feeBps: input.feeBps,
    slippageBps: input.slippageBps,
    ...(input.costAwareRebalance === undefined
      ? {}
      : { costAwareRebalance: input.costAwareRebalance }),
    ...(input.costMultiple === undefined ? {} : { costMultiple: input.costMultiple }),
    ...(input.minCostEdgeMultiple === undefined
      ? {}
      : { minCostEdgeMultiple: input.minCostEdgeMultiple }),
  });
  const net = decision.side === "BUY" ? decision.quantity : decision.side === "SELL" ? -decision.quantity : 0;
  if (decision.side === "HOLD") {
    return ok(
      Object.freeze({
        decisionId: input.decisionId,
        outcome: "NO_ACTION" as const,
        orders: Object.freeze([]),
        netQuantities: Object.freeze({ [input.productId]: net }),
      }),
    );
  }
  const clientOrderId = createClientOrderId(input.agentId, input.cycleId, input.decisionId, 0);
  if (!clientOrderId.ok) return err(clientOrderId.error);
  const intent = createOrderIntent({
    clientOrderId: clientOrderId.value,
    decisionId: input.decisionId,
    strategyIds: ["target-exposure"],
    productId: input.productId,
    side: decision.side,
    type: "MARKET",
    quantity: decision.quantity,
    limitPrice: null,
  });
  if (!intent.ok) return err(intent.error);
  return ok(
    Object.freeze({
      decisionId: input.decisionId,
      outcome: "ALLOCATED" as const,
      orders: Object.freeze([intent.value]),
      netQuantities: Object.freeze({ [input.productId]: net }),
    }),
  );
};
