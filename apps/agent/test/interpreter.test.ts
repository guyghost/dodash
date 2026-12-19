import { executePaperOrder, type PaperPortfolio } from "@dodash/paper-execution";
import { err, ok, type Candle, type OrderIntent } from "@dodash/domain";
import type { WorkflowError } from "@dodash/models";
import { describe, expect, it, vi } from "vitest";

import { parseAgentConfiguration } from "../src/configuration.js";
import { runTradingCycle } from "../src/interpreter.js";
import { createTradingMachineSession } from "../src/machine-session.js";
import type {
  CycleArtifacts,
  MarketSnapshot,
  TradingCycleEffects,
} from "../src/types.js";

const candlesFromCloses = (closes: readonly number[]): Candle[] =>
  closes.map((close, index) => ({
    start: index * 60_000,
    open: close,
    high: close + 1,
    low: Math.max(0.01, close - 1),
    close,
    volume: 10,
  }));

const readyMachine = (agentId: string, strategyIds: readonly string[]) => {
  const session = createTradingMachineSession({ agentId, strategyIds });
  session.send({
    type: "START_REQUESTED",
    permissions: { canControl: true, canTrade: true },
  });
  session.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: 360_000 });
  const record = session.record;
  session.stop();
  return record;
};

const cancellingMachine = (agentId: string, strategyIds: readonly string[]) => {
  const session = createTradingMachineSession({ agentId, strategyIds });
  session.send({
    type: "START_REQUESTED",
    permissions: { canControl: true, canTrade: true },
  });
  session.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: 360_000 });
  session.send({
    type: "KILL_SWITCH_ENGAGED",
    permissions: { canControl: true, canTrade: true },
    controlId: "kill-persist-failure",
  });
  const record = session.record;
  session.stop();
  return record;
};

const configuration = () => {
  const result = parseAgentConfiguration({
    productId: "BTC-USD",
    strategyIds: ["rsi-reversion"],
    candleLimit: 6,
    intervalSeconds: 60,
    indicators: {
      rsiPeriod: 5,
      emaFastPeriod: 3,
      emaSlowPeriod: 5,
      atrPeriod: 3,
      historicalVolatilityPeriod: 2,
      momentumPeriod: 1,
      returnPeriods: [1],
      vwapPeriod: 2,
      relativeVolumePeriod: 1,
      volumeSpikeThreshold: 2,
      volumeTrendPeriod: 2,
      trendStrengthPeriod: 1,
    },
    risk: {
      maxOrderNotional: 2_000,
      maxPositionNotional: 10_000,
      maxGrossExposure: 20_000,
      maxDailyLoss: 1_000,
      cooldownMs: 0,
      stopLossBps: 150,
      takeProfitBps: 300,
    },
    broker: { feeBps: 0, slippageBps: 0 },
  });
  if (!result.ok) throw new Error("invalid test configuration");
  return result.value;
};

const effectsFor = (
  market: MarketSnapshot,
  initialPortfolio: PaperPortfolio,
) => {
  const checkpoints: CycleArtifacts[] = [];
  const intents: OrderIntent[] = [];
  let persistedCycles = 0;
  const effects: TradingCycleEffects = {
    reconcileAccount: async (portfolio, observedAt) =>
      ok({
        snapshotId: `paper:${observedAt}`,
        observedAt,
        portfolio,
        accountEquity:
          portfolio.cash + portfolio.positionQuantity * portfolio.averagePrice,
        otherExposureNotional: 0,
      }),
    fetchMarketData: async () => ok(market),
    ensureSchedule: async () => ok({ nextWakeAt: 420_000 }),
    checkpoint: async (artifacts) => {
      checkpoints.push(artifacts);
      return ok(undefined);
    },
    persistMachine: async () => undefined,
    persistOrderIntent: async (_cycleId, intent) => {
      intents.push(intent);
      return ok(undefined);
    },
    authorize: async () => ok({ issuedAt: 360_000, expiresAt: 420_000 }),
    submitOrder: async (
      intent,
      _riskDecision,
      _authorization,
      price,
      portfolio,
      triggeredAt,
    ) => {
      const execution = executePaperOrder(portfolio, intent, price, triggeredAt, {
        feeBps: 0,
        slippageBps: 0,
      });
      if (!execution.ok) {
        const error: WorkflowError = {
          phase: "execution",
          code: "ORDER_REJECTED",
          retryable: false,
        };
        return { status: "REJECTED", error };
      }
      return {
        status: "CONFIRMED",
        exchangeOrderId: execution.value.trade.fill.exchangeOrderId,
        portfolio: execution.value.portfolio,
        fill: execution.value.trade.fill,
      };
    },
    reconcileOrder: async () =>
      ok({
        status: "REJECTED" as const,
        error: {
          phase: "execution" as const,
          code: "ORDER_REJECTED" as const,
          retryable: false,
        },
      }),
    cancelCurrentEffect: async () => ok(undefined),
    persistCycle: async () => {
      persistedCycles += 1;
      return ok(undefined);
    },
  };
  return {
    checkpoints,
    effects,
    initialPortfolio,
    intents,
    get persistedCycles() {
      return persistedCycles;
    },
  };
};

describe("runTradingCycle — NEXT_PRIMARY_CLOSE", () => {
  const now = 1_800_000;
  const long = { cash: 9_000, positionQuantity: 10, averagePrice: 100 };
  const flat = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
  const ready = {
    kind: "READY" as const, portfolio: long, lastTradeAt: 0, revision: 3,
    dailyRiskWindow: null, dailyPnl: -42,
    paperProtection: {
      side: "LONG" as const, averagePrice: 100, enteredAt: 0,
      extremePrice: 100, stopLossPrice: 99.5, takeProfitPrice: 101.5,
    },
  };
  const fixture = () => {
    const base = configuration();
    const config = {
      ...base, timeframe: "FIVE_MINUTE" as const, intervalSeconds: 300,
      strategyOptions: { positionAware: true }, executionStyle: "LIMIT_PASSIVE" as const,
      passiveExecution: "NEXT_PRIMARY_CLOSE" as const,
      risk: { ...base.risk, stopLossBps: 50, takeProfitBps: 150 },
    };
    const market: MarketSnapshot = {
      productId: config.productId, timeframe: config.timeframe, source: "coinbase", cached: false,
      candles: [100, 100.4, 100.8, 101.2, 101.6, 102].map((close, i) => ({
        start: i * 300_000, open: close, high: close + 0.05, low: close - 0.05, close, volume: 10,
      })),
    };
    const { effects, intents } = effectsFor(market, flat);
    effects.settlePassiveBeforeDecision = async () => ok(ready);
    const input = {
      configuration: config, agentId: "passive", machine: readyMachine("passive", config.strategyIds),
      artifacts: null, previousIndicators: null, portfolio: flat, dailyPnl: 0, lastTradeAt: null,
      triggeredAt: now + 1_000, cycleId: "wake", now: () => now + 1_000, triggerAlarm: true, effects,
    };
    const reduction: OrderIntent = {
      clientOrderId: "stop:parent", decisionId: "decision:wake", strategyIds: config.strategyIds,
      productId: config.productId, type: "MARKET", side: "SELL", quantity: 10, limitPrice: null,
    };
    return { input, effects, intents, market, reduction };
  };

  it.each([false, true])("persiste ORDER_PENDING sans fill ni seconde soumission (réponse perdue : %s)", async (lost) => {
    const { input, effects, intents } = fixture();
    effects.fetchOrderBook = async () => ({ bestBid: 101, bestAsk: 104, spreadBps: 0 });
    const propose = vi.fn(async () => ({ approved: true, reasonCode: null }));
    effects.proposePortfolioRisk = propose;
    const submit = vi.fn<TradingCycleEffects["submitOrder"]>(async () => lost
      ? { status: "UNKNOWN", error: { phase: "execution", code: "ORDER_OUTCOME_UNKNOWN", retryable: true } }
      : { status: "LIMIT_ACCEPTED" });
    effects.submitOrder = submit;
    effects.reconcileOrder = async () => ok({ status: "LIMIT_ACCEPTED" });
    const result = await runTradingCycle(input);
    expect(result.machine.context).toMatchObject({ outcome: "ORDER_PENDING", orderMayBeInFlight: false });
    expect(result.artifacts?.execution).toBeUndefined();
    expect(result.portfolio).toEqual(long);
    expect(result.dailyPnl).toBe(-42);
    expect(intents).toHaveLength(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[6]).toMatchObject({ passiveExecution: "NEXT_PRIMARY_CLOSE", order: intents[0] });
    expect(result.artifacts?.risk).toMatchObject({ status: "APPROVED", stopLossPrice: 104 * 1.005 });
    expect(propose).toHaveBeenCalledWith("BTC-USD", 1020, { currentQuantity: 10, projectedQuantity: 0 });
  });

  it("n'applique pas une fausse confirmation immédiate de LIMIT, même au rapprochement", async () => {
    const { input, effects } = fixture();
    const confirmation = { status: "CONFIRMED" as const, exchangeOrderId: "invalid", portfolio: flat, fill: null };
    effects.submitOrder = async () => confirmation;
    effects.reconcileOrder = async () => ok(confirmation);
    const result = await runTradingCycle(input);
    expect(result.machine.value).toBe("failed");
    expect(result.machine.context.lastError?.code).toBe("RECONCILIATION_FAILURE");
    expect(result.portfolio).toEqual(long);
    expect(result.artifacts?.execution).toBeUndefined();
  });

  it("plafonne défensivement un achat spot avant risque au prix limite avec frais maker seuls", async () => {
    const { input, effects, market, intents } = fixture();
    const portfolio = { ...flat, cash: 25 };
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, portfolio, paperProtection: null, lastTradeAt: null });
    effects.fetchMarketData = async () => ok({ ...market, candles: candlesFromCloses([10, 9, 8, 7, 6, 5])
      .map((c, i) => ({ ...c, start: i * 300_000 })) });
    effects.fetchOrderBook = async () => ({ bestBid: 5, bestAsk: 5, spreadBps: 0 });
    effects.submitOrder = async () => ({ status: "LIMIT_ACCEPTED" });
    // Le parseur P0.4 n'active pas encore cette configuration sans shorts.
    const result = await runTradingCycle({ ...input, configuration: {
      ...input.configuration, strategyOptions: { positionAware: false },
      broker: { feeBps: 50, makerFeeBps: 10, slippageBps: 20 },
    } });
    const quantity = portfolio.cash / (5 * 1.001);
    expect(intents[0]?.quantity).toBeCloseTo(quantity);
    expect(result.artifacts?.risk).toMatchObject({ projectedPositionNotional: quantity * 5 });
    expect(result.artifacts?.allocation?.orders[0]).toEqual(intents[0]);
  });

  it("refuse le repli MARKET d'un carnet invalide", async () => {
    const { input, effects, intents } = fixture();
    effects.fetchOrderBook = async () => ({ bestBid: 0, bestAsk: 0, spreadBps: 0 });
    const result = await runTradingCycle(input);
    expect(result.machine.context.lastError?.code).toBe("ALLOCATION_FAILURE");
    expect(intents).toHaveLength(0);
  });

  it("WAIT replanifie sans avancer la clôture ni calculer d'indicateurs", async () => {
    const { input, effects } = fixture();
    effects.settlePassiveBeforeDecision = async () => ok({ kind: "WAIT" });
    const result = await runTradingCycle(input);
    expect(result.machine.value).toBe("waiting");
    expect(result.machine.context.lastDecisionCandleClosedAt).toBeNull();
    expect(result.artifacts?.indicators).toBeUndefined();
    expect(result.artifacts?.passiveExecution).toBe("NEXT_PRIMARY_CLOSE");
  });

  it("réhydrate avant déduplication, sans réclamer les mèches précédant le fill", async () => {
    const { input, effects } = fixture();
    const protection = { ...ready.paperProtection, enteredAt: now };
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, lastTradeAt: now, paperProtection: protection });
    const result = await runTradingCycle({ ...input, machine: {
      ...input.machine, context: { ...input.machine.context, lastDecisionCandleClosedAt: now },
    } });
    expect(result.portfolio).toEqual(long);
    expect(result.machine.context.paperProtection).toEqual(protection);
    expect(result.artifacts?.indicators).toBeUndefined();
  });

  it("ignore les mèches antérieures à T+D mais évalue la clôture après ouverture", async () => {
    const { input, effects, market, intents } = fixture();
    effects.fetchMarketData = async () => ok({
      ...market,
      candles: market.candles.map((c, i) => i !== 5 ? c : { ...c, low: 90, high: 110, close: 100 }),
    });
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, lastTradeAt: now,
      paperProtection: { ...ready.paperProtection, enteredAt: now },
    });
    const result = await runTradingCycle(input);
    expect(result.artifacts?.indicators).toBeDefined();
    expect(result.machine.context.paperProtection).toMatchObject({ enteredAt: now, extremePrice: 100 });
    expect(intents).toHaveLength(0);
  });

  it("conserve l'ancre du stop après réduction partielle à T+D", async () => {
    const { input, effects } = fixture();
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, lastTradeAt: now });
    effects.submitOrder = async () => ({ status: "LIMIT_ACCEPTED" });
    const result = await runTradingCycle(input);
    expect(result.machine.context.paperProtection?.enteredAt).toBe(0);
    expect(result.artifacts?.paperProtection?.enteredAt).toBe(0);
  });

  it("interdit une réduction au prix périmé d'une clôture historique", async () => {
    const { input, effects, reduction, intents } = fixture();
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, reduction });
    const late = now + 900_000;
    const result = await runTradingCycle({ ...input, now: () => late, triggeredAt: late });
    expect(result.machine.context.lastError?.code).toBe("STALE_MARKET_DATA");
    expect(result.artifacts?.indicators).toBeUndefined();
    expect(intents).toHaveLength(0);
  });

  it.each([true, false])("PRIOR_STOP traite la réduction unique avant toute stratégie (approuvée : %s)", async (approved) => {
    const { input, effects, reduction, intents } = fixture();
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, reduction });
    effects.proposePortfolioRisk = async () => ({ approved, reasonCode: null });
    const result = await runTradingCycle({ ...input, breakoutDiagnostic: { mode: "DIRECTIONAL", record: () => { throw Error("unexpected entry"); } } });
    expect(result.artifacts?.indicators).toBeUndefined();
    expect(result.artifacts?.order).toEqual(reduction);
    expect(intents).toEqual(approved ? [reduction] : []);
    expect(result.machine.context.outcome).toBe(approved ? "ORDER_CONFIRMED" : "RISK_REJECTED");
    expect(result.portfolio.positionQuantity).toBe(approved ? 0 : 10);
  });

  it("PRIOR_STOP refuse une inversion", async () => {
    const { input, effects, reduction, intents } = fixture();
    effects.settlePassiveBeforeDecision = async () => ok({ ...ready, reduction: { ...reduction, quantity: 11 } });
    const result = await runTradingCycle(input);
    expect(result.machine.context.lastError?.code).toBe("ORDER_INTENT_FAILURE");
    expect(intents).toHaveLength(0);
  });

  it.each(["MISSING_EXECUTION_CANDLE", "INVALID_EXECUTION_CANDLE"] as const)("%s bloque la décision", async (code) => {
    const { input, effects, intents } = fixture();
    effects.settlePassiveBeforeDecision = async () => err({ phase: "market-data", code, retryable: code === "MISSING_EXECUTION_CANDLE" });
    const result = await runTradingCycle(input);
    expect(result.machine.value).toBe(code === "MISSING_EXECUTION_CANDLE" ? "retryingMarketData" : "failed");
    expect(result.machine.context.lastError?.code).toBe(code);
    expect(result.artifacts?.indicators).toBeUndefined();
    expect(intents).toHaveLength(0);
  });
});

describe("runTradingCycle", () => {
  it("persists a terminal cancellation failure before entering failed", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 10, 10, 10, 10, 10]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );

    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: cancellingMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-cancel-failed",
      now: () => 360_000,
      triggerAlarm: false,
      effects: {
        ...fixture.effects,
        cancelCurrentEffect: async () =>
          err({
            phase: "cancellation",
            code: "CANCELLATION_FAILURE",
            retryable: false,
          }),
      },
    });

    expect(result.machine.value).toBe("failed");
    expect(result.machine.context.terminalFailure).toBe(true);
    expect(fixture.persistedCycles).toBe(1);
  });

  it("executes an oversold paper order through the XState phases", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );

    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-1",
      now: () => 360_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });

    expect(result.machine.value).toBe("waiting");
    expect(result.machine.context.outcome).toBe("ORDER_CONFIRMED");
    expect(result.portfolio.positionQuantity).toBeGreaterThan(0);
    expect(fixture.intents).toHaveLength(1);
    expect(fixture.persistedCycles).toBe(1);
    expect(fixture.checkpoints.length).toBeGreaterThan(5);
  });

  it("fails terminally with a freshly reconciled flat account when protection fails", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const flattened = { cash: 9_950, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );

    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-protection-failed",
      now: () => 360_000,
      triggerAlarm: true,
      effects: {
        ...fixture.effects,
        submitOrder: async () => ({
          status: "UNKNOWN",
          exchangeOrderId: "parent-order-1",
          error: {
            phase: "execution",
            code: "ORDER_OUTCOME_UNKNOWN",
            retryable: true,
          },
        }),
        reconcileOrder: async () =>
          ok({
            status: "PROTECTION_FAILED" as const,
            exchangeOrderId: "parent-order-1",
            protectiveOrderId: "protective-order-1",
            portfolio: flattened,
            fill: null,
            accountEquity: 9_950,
            otherExposureNotional: 0,
            observedAt: 360_001,
            error: {
              phase: "reconciliation" as const,
              code: "INVALID_RESPONSE" as const,
              retryable: false,
            },
          }),
      },
    });

    expect(result.machine.value).toBe("failed");
    expect(result.machine.context.terminalFailure).toBe(true);
    expect(result.machine.context.outcome).toBe("FAILED");
    expect(result.portfolio).toEqual(flattened);
    // models/daily-risk.md §3 : en paper, la réconciliation (équité au coût)
    // ne ré-ancre jamais la fenêtre journalière — le runtime la résout sur
    // le mark daté. Le PnL fourni en entrée est donc porté inchangé.
    expect(result.dailyPnl).toBe(0);
    expect(result.artifacts?.execution).toMatchObject({
      exchangeOrderId: "parent-order-1",
      protectiveOrderId: "protective-order-1",
    });
  });

  it("keeps the runtime dailyPnl through paper account reconciliation (daily-risk.md §3)", async () => {
    const config = configuration();
    const portfolio = { cash: 9_000, positionQuantity: 0.01, averagePrice: 100_000 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );
    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: -25,
      dailyRiskWindow: { utcDayStart: 0, openingEquity: 9_925 },
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-paper-daily-pnl",
      now: () => 360_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });
    expect(result.dailyPnl).toBe(-25);
    expect(result.dailyRiskWindow).toEqual({ utcDayStart: 0, openingEquity: 9_925 });
  });

  it("persists NO_ACTION without creating an order", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 10, 10, 10, 10, 10]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );
    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-2",
      now: () => 360_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });
    expect(result.machine.context.outcome).toBe("NO_ACTION");
    expect(result.portfolio).toEqual(portfolio);
    expect(fixture.intents).toHaveLength(0);
    expect(fixture.persistedCycles).toBe(1);
  });

  it("does not recompute or trade a decision candle already persisted", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );
    const persisted = readyMachine("agent-1", config.strategyIds);
    const machine = {
      ...persisted,
      context: {
        ...persisted.context,
        lastDecisionCandleClosedAt: 360_000,
      },
    };

    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine,
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 420_000,
      cycleId: "cycle-duplicate-candle",
      now: () => 420_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });

    expect(result.machine.context.outcome).toBe("NO_ACTION");
    expect(result.portfolio).toEqual(portfolio);
    expect(result.previousIndicators).toBeNull();
    expect(fixture.intents).toHaveLength(0);
    expect(fixture.persistedCycles).toBe(1);
  });

  it("sizes active signals from the configured target notional", async () => {
    const config = {
      ...configuration(),
      sizingPolicy: {
        type: "TARGET_SIGNAL_NOTIONAL" as const,
        targetSignalNotional: 1_000,
        confidenceCalibration: "POWER_THIRD" as const,
      },
    };
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "coinbase",
        cached: false,
      },
      portfolio,
    );

    await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-target-sized",
      now: () => 360_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });

    expect(fixture.intents).toHaveLength(1);
    expect(fixture.intents[0]?.quantity).toBe(200);
  });

  it("decides from a Hyperliquid candle mark when that series served the cycle", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const valuationMark = {
      price: 5,
      source: "HYPERLIQUID_CANDLE_CLOSE" as const,
      timeframe: config.timeframe,
      candleClosedAt: 360_000,
      maxMarketStalenessMs: config.maxMarketStalenessMs,
    };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "hyperliquid",
        cached: false,
        valuationMark,
      },
      portfolio,
    );

    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-hyperliquid-mark",
      now: () => 360_000,
      triggerAlarm: true,
      effects: fixture.effects,
    });

    expect(result.machine.context.outcome).toBe("ORDER_CONFIRMED");
    expect(fixture.intents).toHaveLength(1);
    expect(fixture.checkpoints.at(-1)?.market).toMatchObject({
      source: "hyperliquid",
      valuationMark,
    });
  });

  it("fails the cycle when Hyperliquid and dYdX are both down", async () => {
    const config = configuration();
    const portfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
    const fixture = effectsFor(
      {
        productId: config.productId,
        timeframe: config.timeframe,
        candles: candlesFromCloses([10, 9, 8, 7, 6, 5]),
        source: "hyperliquid",
        cached: false,
      },
      portfolio,
    );
    const result = await runTradingCycle({
      agentId: "agent-1",
      configuration: config,
      machine: readyMachine("agent-1", config.strategyIds),
      artifacts: null,
      previousIndicators: null,
      portfolio,
      dailyPnl: 0,
      lastTradeAt: null,
      triggeredAt: 360_000,
      cycleId: "cycle-sources-exhausted",
      now: () => 360_000,
      triggerAlarm: true,
      effects: {
        ...fixture.effects,
        fetchMarketData: async () =>
          err({
            phase: "market-data",
            code: "MARKET_SOURCES_EXHAUSTED",
            retryable: false,
          }),
      },
    });
    expect(result.machine.context.outcome).toBe("FAILED");
    expect(result.machine.context.lastError).toMatchObject({
      code: "MARKET_SOURCES_EXHAUSTED",
    });
    expect(fixture.intents).toHaveLength(0);
  });

  describe("scheduled market retries (models/market-retry-schedule.md)", () => {
    const rateLimited = (retryAfterMs?: number): WorkflowError => ({
      phase: "market-data",
      code: "RATE_LIMITED",
      retryable: true,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
    const market = (config: ReturnType<typeof configuration>): MarketSnapshot => ({
      productId: config.productId,
      timeframe: config.timeframe,
      candles: candlesFromCloses([10, 10, 10, 10, 10, 10]),
      source: "coinbase",
      cached: false,
    });
    const run = (
      fixture: ReturnType<typeof effectsFor>,
      machine: ReturnType<typeof readyMachine>,
      overrides: Partial<Omit<Parameters<typeof runTradingCycle>[0], "now">> & {
        readonly fetches: readonly (WorkflowError | "ok")[];
        readonly scheduled: number[];
        readonly clock: number;
      },
    ) => {
      const config = configuration();
      const queue = [...overrides.fetches];
      const fetchMarketData = vi.fn(async () => {
        const next = queue.shift();
        return next === "ok" || next === undefined ? ok(market(config)) : err(next);
      });
      return runTradingCycle({
        agentId: "agent-1",
        configuration: config,
        machine,
        artifacts: null,
        previousIndicators: null,
        portfolio: fixture.initialPortfolio,
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: 360_000,
        cycleId: "cycle-retry",
        triggerAlarm: true,
        now: () => overrides.clock,
        effects: {
          ...fixture.effects,
          fetchMarketData,
          scheduleRetry: async (at) => {
            overrides.scheduled.push(at);
          },
        },
        ...(overrides.artifacts === undefined ? {} : { artifacts: overrides.artifacts }),
        ...(overrides.triggerAlarm === undefined ? {} : { triggerAlarm: overrides.triggerAlarm }),
      }).then((result) => ({ result, fetchMarketData }));
    };

    it("persists the retry deadline, schedules one alarm and does not refetch immediately", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const { result, fetchMarketData } = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited(9_000)],
        scheduled,
        clock: 360_500,
      });
      expect(fetchMarketData).toHaveBeenCalledTimes(1);
      expect(result.machine.value).toBe("retryingMarketData");
      expect(result.machine.context.attempts.marketData).toBe(1);
      expect(result.artifacts?.marketRetry).toEqual({
        attempt: 1,
        // Échéance alignée sur la seconde (amendement 2026-10-07).
        nextRetryAt: 421_000,
        deadlineAt: 360_000 + 90_000,
        errorCode: "RATE_LIMITED",
      });
      expect(scheduled).toEqual([421_000]);
      expect(fixture.persistedCycles).toBe(0);
      // Le checkpoint de l'échéance précède la programmation de l'alarme.
      expect(fixture.checkpoints.at(-1)?.marketRetry?.nextRetryAt).toBe(421_000);
    });

    it("waits without any effect before the persisted deadline", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()],
        scheduled,
        clock: 360_500,
      });
      const resumed = await run(fixture, first.result.machine, {
        fetches: ["ok"],
        scheduled,
        clock: 400_000,
        artifacts: first.result.artifacts,
        triggerAlarm: false,
      });
      expect(resumed.fetchMarketData).not.toHaveBeenCalled();
      expect(resumed.result.machine.value).toBe("retryingMarketData");
      expect(scheduled).toEqual([421_000]);
    });

    it("refetches once the deadline is reached and completes the cycle", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()],
        scheduled,
        clock: 360_500,
      });
      const resumed = await run(fixture, first.result.machine, {
        fetches: ["ok"],
        scheduled,
        clock: 421_000,
        artifacts: first.result.artifacts,
        triggerAlarm: false,
      });
      expect(resumed.fetchMarketData).toHaveBeenCalledTimes(1);
      expect(resumed.result.machine.value).toBe("waiting");
      expect(resumed.result.machine.context.outcome).toBe("NO_ACTION");
      expect(fixture.persistedCycles).toBe(1);
    });

    it("rejects a successful refetch received after the original decision window", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()], scheduled, clock: 360_500,
      });
      const resumed = await run(fixture, first.result.machine, {
        fetches: ["ok"], scheduled, clock: 450_001,
        artifacts: first.result.artifacts, triggerAlarm: false,
      });
      expect(resumed.result.artifacts?.indicators).toBeUndefined();
      expect(resumed.result.artifacts?.signals).toBeUndefined();
      expect(fixture.intents).toEqual([]);
      expect(resumed.result.machine.context.lastDecisionCandleClosedAt).toBeNull();
      expect(resumed.result.machine.context.lastError?.code).toBe("STALE_MARKET_DATA");
      expect(resumed.result.machine.context.outcome).toBe("NO_ACTION");
      expect(fixture.persistedCycles).toBe(1);
    });

    it("closes a resumed cycle without replaying the grid alarm with its old identity", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()], scheduled, clock: 360_500,
      });
      const resumed = await run(fixture, first.result.machine, {
        fetches: ["ok"], scheduled, clock: 421_000,
        artifacts: first.result.artifacts, triggerAlarm: true,
      });
      expect(resumed.result.machine.value).toBe("waiting");
      expect(resumed.result.machine.context.lastError?.code).not.toBe("DUPLICATE_ALARM");
      expect(resumed.result.artifacts?.cycleId).toBe("cycle-retry");
      expect(fixture.persistedCycles).toBe(1);
    });

    it.each(["fetch", "checkpoint"])("reads freshness after a slow %s crosses the deadline", async (slowEffect) => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const submitOrder = vi.fn(fixture.effects.submitOrder);
      let clock = 360_000;
      const result = await runTradingCycle({
        agentId: "agent-1", configuration: config,
        machine: readyMachine("agent-1", config.strategyIds),
        artifacts: null, previousIndicators: null,
        portfolio: fixture.initialPortfolio, dailyPnl: 0, lastTradeAt: null,
        triggeredAt: 360_000, cycleId: "cycle-slow-market", triggerAlarm: true,
        now: () => clock,
        effects: {
          ...fixture.effects,
          fetchMarketData: async () => {
            if (slowEffect === "fetch") clock = 450_001;
            return ok(market(config));
          },
          checkpoint: async (artifacts) => {
            if (slowEffect === "checkpoint" && artifacts.market !== undefined) clock = 450_001;
            return fixture.effects.checkpoint(artifacts);
          },
          submitOrder,
        },
      });
      expect(result.artifacts?.indicators).toBeUndefined();
      expect(result.artifacts?.signals).toBeUndefined();
      expect(result.machine.context.outcome).toBe("NO_ACTION");
      expect(result.machine.context.lastError?.code).toBe("STALE_MARKET_DATA");
      expect(submitOrder).not.toHaveBeenCalled();
    });

    it("keeps stop priority while a market retry is pending", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()], scheduled, clock: 360_500,
      });
      const session = createTradingMachineSession({ agentId: "agent-1", strategyIds: config.strategyIds }, first.result.machine);
      session.send({ type: "STOP_REQUESTED", permissions: { canControl: true, canTrade: true } });
      const stopped = session.record;
      session.stop();
      const resumed = await run(fixture, stopped, {
        fetches: ["ok"], scheduled, clock: 450_001,
        artifacts: first.result.artifacts, triggerAlarm: false,
      });
      expect(resumed.fetchMarketData).not.toHaveBeenCalled();
      expect(resumed.result.machine.value).toBe("stopped");
      expect(fixture.intents).toEqual([]);
    });

    it("refetches when the second-granular alarm fires for an unaligned first attempt (constat AE 2026-10-07)", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const first = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited()],
        scheduled,
        clock: 360_368,
      });
      // Alarme ponctuelle du SDK agents : stockée en secondes entières
      // (floor), déclenchée dès floor(maintenant) ≥ time.
      const alarmFiresAt = Math.floor((scheduled[0] ?? 0) / 1_000) * 1_000;
      const resumed = await run(fixture, first.result.machine, {
        fetches: ["ok"],
        scheduled,
        clock: alarmFiresAt,
        artifacts: first.result.artifacts,
        triggerAlarm: false,
      });
      expect(resumed.fetchMarketData).toHaveBeenCalledTimes(1);
      expect(resumed.result.machine.value).toBe("waiting");
      expect(resumed.result.machine.context.outcome).toBe("NO_ACTION");
    });

    it("fails in a single refetch when the decision deadline is already past", async () => {
      const config = configuration();
      const fixture = effectsFor(market(config), { cash: 10_000, positionQuantity: 0, averagePrice: 0 });
      const scheduled: number[] = [];
      const { result, fetchMarketData } = await run(fixture, readyMachine("agent-1", config.strategyIds), {
        fetches: [rateLimited(), rateLimited(), rateLimited(), rateLimited()],
        scheduled,
        clock: 445_000, // échéance 450 000 : aucun délai ≥ 60 s ne tient
      });
      expect(scheduled).toEqual([]);
      expect(fetchMarketData).toHaveBeenCalledTimes(4);
      expect(result.machine.context.outcome).toBe("FAILED");
      expect(fixture.persistedCycles).toBe(1);
    });
  });

  describe("LIMIT_PASSIVE, maxSpreadBps et strategyOptions dans runTradingCycle", () => {
    it("émet un ordre LIMIT au bestBid via fetchOrderBook et bloque si le spread dépasse maxSpreadBps", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        strategyIds: ["rsi-reversion"],
        candleLimit: 6,
        intervalSeconds: 60,
        executionStyle: "LIMIT_PASSIVE",
        maxSpreadBps: 10,
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 150,
          takeProfitBps: 300,
        },
        broker: { feeBps: 10, slippageBps: 20, makerFeeBps: 1 },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      // Baisse régulière -> RSI < 30 -> signal BUY
      const candles = candlesFromCloses([110, 108, 106, 104, 102, 100]);
      const snapshot: MarketSnapshot = {
        productId: config.productId,
        timeframe: config.timeframe,
        candles,
        source: "coinbase",
        cached: false,
      };
      const portfolio: PaperPortfolio = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
      const submitted: OrderIntent[] = [];
      const baseEffects: TradingCycleEffects = {
        reconcileAccount: async (p, observedAt) =>
          ok({
            snapshotId: `s:${observedAt}`,
            observedAt,
            portfolio: p,
            accountEquity: p.cash,
            otherExposureNotional: 0,
          }),
        fetchMarketData: async () => ok(snapshot),
        fetchOrderBook: async () => ({ bestBid: 99.5, bestAsk: 99.55, spreadBps: 5 }),
        ensureSchedule: async () => ok({ nextWakeAt: 420_000 }),
        checkpoint: async () => ok(undefined),
        persistMachine: async () => undefined,
        persistOrderIntent: async (_id, intent) => {
          submitted.push(intent);
          return ok(undefined);
        },
        authorize: async () => ok({ issuedAt: 360_000, expiresAt: 420_000 }),
        submitOrder: async (intent, _r, _a, price, p, at) => {
          const ex = executePaperOrder(p, intent, price, at, config.broker);
          if (!ex.ok) throw new Error("paper failed");
          return {
            status: "CONFIRMED",
            exchangeOrderId: ex.value.trade.fill.exchangeOrderId,
            portfolio: ex.value.portfolio,
            fill: ex.value.trade.fill,
          };
        },
        reconcileOrder: async () => {
          throw new Error("no reconcile expected");
        },
        cancelCurrentEffect: async () => ok(undefined),
        persistCycle: async () => ok(undefined),
      };

      const filled = await runTradingCycle({
        agentId: "agent-limit",
        configuration: config,
        machine: readyMachine("agent-limit", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio,
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: 360_000,
        cycleId: "cycle-limit-fill",
        now: () => 360_000,
        triggerAlarm: true,
        effects: baseEffects,
      });
      expect(filled.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(submitted[0]?.type).toBe("LIMIT");
      expect(submitted[0]?.limitPrice).toBe(99.5);
      expect(filled.artifacts?.execution?.fill?.price).toBe(99.5);

      const wideSpread = await runTradingCycle({
        agentId: "agent-limit",
        configuration: config,
        machine: readyMachine("agent-limit", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio,
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: 360_000,
        cycleId: "cycle-limit-wide",
        now: () => 360_000,
        triggerAlarm: true,
        effects: {
          ...baseEffects,
          fetchOrderBook: async () => ({ bestBid: 99, bestAsk: 101, spreadBps: 200 }),
        },
      });
      expect(wideSpread.machine.context.outcome).toBe("NO_ACTION");
      expect(submitted.length).toBe(1);
    });

    it("transmet strategyOptions.positionAware à rsi-reversion pour bloquer un doublon LONG", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        strategyIds: ["rsi-reversion"],
        strategyOptions: { positionAware: true },
        candleLimit: 6,
        intervalSeconds: 60,
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 150,
          takeProfitBps: 300,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      const candles = candlesFromCloses([110, 108, 106, 104, 102, 100]);
      const snapshot: MarketSnapshot = {
        productId: config.productId,
        timeframe: config.timeframe,
        candles,
        source: "coinbase",
        cached: false,
      };
      const submitted: OrderIntent[] = [];
      const result = await runTradingCycle({
        agentId: "agent-pos-aware",
        configuration: config,
        machine: readyMachine("agent-pos-aware", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 0.5, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: 360_000,
        cycleId: "cycle-pos-aware",
        now: () => 360_000,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () => ok(snapshot),
          ensureSchedule: async () => ok({ nextWakeAt: 420_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            submitted.push(intent);
            return ok(undefined);
          },
          authorize: async () => ok({ issuedAt: 360_000, expiresAt: 420_000 }),
          submitOrder: async () => {
            throw new Error("no order expected");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(result.machine.context.outcome).toBe("NO_ACTION");
      expect(result.artifacts?.signals?.[0]?.reasonCode).toBe("RSI_ALREADY_LONG");
      expect(submitted).toEqual([]);
    });

    it("Amendement v7 (INV-AR4) : PAPER_STOP_LOSS force MARKET (taker+slippage), PAPER_TAKE_PROFIT reste LIMIT", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["rsi-reversion"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 6,
        intervalSeconds: 300,
        maxMarketStalenessMs: 360_000,
        broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 150,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      const make5m = (closes: readonly number[], wick = 0.2): readonly Candle[] =>
        closes.map((close, index) => ({
          start: index * 300_000,
          open: close,
          high: close + wick,
          low: close - wick,
          close,
          volume: 10,
        }));

      // 1) Stop-Loss : position LONG @ 100, close @ 99.0 (-100 bps <= -50 bps SL)
      const slOrders: OrderIntent[] = [];
      const slCandles = make5m([100, 99.9, 99.7, 99.5, 99.3, 99.0]);
      const slNow = slCandles.at(-1)!.start + 300_000;
      const slResult = await runTradingCycle({
        agentId: "agent-v7-sl",
        configuration: config,
        machine: readyMachine("agent-v7-sl", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: slNow,
        cycleId: "cycle-v7-sl",
        now: () => slNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: slCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: slNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            slOrders.push(intent);
            return ok(undefined);
          },
          authorize: async () => ok({ issuedAt: slNow, expiresAt: slNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, config.broker);
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(slResult.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(slOrders[0]?.type).toBe("MARKET");
      expect(slOrders[0]?.limitPrice).toBeNull();
      // Slippage 2 bps sur SELL @ 99.0 → 99.0 * (1 - 0.0002) = 98.9802
      expect(slResult.artifacts?.execution?.fill?.price).toBeCloseTo(99.0 * (1 - 2 / 10_000));

      // 2) Take-Profit : position LONG @ 100, close @ 102.0 (+200 bps >= +150 bps TP)
      // Mèche resserrée (±0.05) pour ne pas croiser le trailing stop Tier-2 (25 bps sous high).
      const tpOrders: OrderIntent[] = [];
      const tpCandles = make5m([100, 100.4, 100.8, 101.2, 101.6, 102.0], 0.05);
      const tpNow = tpCandles.at(-1)!.start + 300_000;
      const tpResult = await runTradingCycle({
        agentId: "agent-v7-tp",
        configuration: config,
        machine: readyMachine("agent-v7-tp", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: tpNow,
        cycleId: "cycle-v7-tp",
        now: () => tpNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: tpCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: tpNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            tpOrders.push(intent);
            return ok(undefined);
          },
          authorize: async () => ok({ issuedAt: tpNow, expiresAt: tpNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, config.broker);
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(tpResult.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(tpOrders[0]?.type).toBe("LIMIT");
      expect(tpOrders[0]?.limitPrice).toBe(102.0);
      expect(tpResult.artifacts?.execution?.fill?.price).toBe(102.0);
    });

    it("Amendement v7 (INV-AR5) : bloque BUY contre-tendance sous EMA60 (5m) même avec RSI <= 20", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["rsi-reversion"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 65,
        intervalSeconds: 300,
        maxMarketStalenessMs: 360_000,
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 150,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      // 60 bougies plates à 100 puis 5 bougies en chute → close < EMA60 et RSI << 20
      const closes = [...Array(60).fill(100), 99, 98, 97, 96, 95];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: close,
        high: close + 0.1,
        low: close - 0.1,
        close,
        volume: 10,
      }));
      const now = candles.at(-1)!.start + 300_000;
      const submitted: OrderIntent[] = [];
      const result = await runTradingCycle({
        agentId: "agent-v7-trend",
        configuration: config,
        machine: readyMachine("agent-v7-trend", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: now,
        cycleId: "cycle-v7-trend",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            submitted.push(intent);
            return ok(undefined);
          },
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async () => {
            throw new Error("no order expected");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(result.artifacts?.signals?.[0]?.side).toBe("BUY");
      expect(result.machine.context.outcome).toBe("NO_ACTION");
      expect(submitted).toEqual([]);
    });

    it("Amendement v7 (5m) : filtre une sortie stratégie non protectrice à +30 bps (< +45 bps et RSI < 75)", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["breakout"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 22,
        intervalSeconds: 300,
        maxMarketStalenessMs: 360_000,
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 150,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      // Position LONG @ 100.0 ; 21 bougies à 100.50 puis cassure bas de range à 100.30 (+30 bps, RSI bas < 75)
      const closes = [...Array(21).fill(100.5), 100.3];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: close,
        high: close + 0.05,
        low: close - 0.05,
        close,
        volume: 10,
      }));
      const now = candles.at(-1)!.start + 300_000;
      const submitted: OrderIntent[] = [];
      const result = await runTradingCycle({
        agentId: "agent-v7-5m-exit",
        configuration: config,
        machine: readyMachine("agent-v7-5m-exit", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: now,
        cycleId: "cycle-v7-5m-exit",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            submitted.push(intent);
            return ok(undefined);
          },
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async () => {
            throw new Error("no order expected");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(result.artifacts?.signals?.[0]?.side).toBe("SELL");
      expect(result.machine.context.outcome).toBe("NO_ACTION");
      expect(submitted).toEqual([]);
    });

    const fiveMinuteBreakoutConfig = () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["breakout"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 25,
        intervalSeconds: 300,
        maxMarketStalenessMs: 420_000,
        maxDecisionNotional: 1_000,
        indicators: {
          rsiPeriod: 14,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 300_000,
          stopLossBps: 50,
          takeProfitBps: 150,
          atrStopLossMultiple: 1.8,
          atrTakeProfitMultiple: 3.5,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      return parsed.value;
    };

    it("applique le cooldown 5m, protège l'ouverture et vérifie le filtre BTC et les mèches (INV-AR15/17/18)", async () => {
      const config = fiveMinuteBreakoutConfig();
      // 21 bougies en oscillation autour de 100 puis cassure haussière franche à 100.50 (closePos >= 0.65, >= +0.12x ATR, sous RSI 66 et < 1.95x ATR)
      const closes = [
        100, 100.2, 99.8, 100.1, 99.9, 100.2, 99.8, 100.1, 99.9, 100.2,
        99.8, 100.1, 99.9, 100.2, 99.8, 100.1, 99.9, 100.2, 99.8, 100.1,
        100.0, 100.5,
      ];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: index === closes.length - 1 ? 100.1 : close - 0.05,
        high: index === closes.length - 1 ? 100.55 : Math.min(100.4, close + 0.2),
        low: index === closes.length - 1 ? 100.05 : close - 0.2,
        close,
        volume: 20,
      }));
      const now = candles.at(-1)!.start + 300_000;

      // 1) Cooldown 5m = 3 * 300_000 = 900_000 ms : bloqué 10 min (600_000 ms) après clôture
      const cooledResult = await runTradingCycle({
        agentId: "agent-v10-cd",
        configuration: config,
        machine: readyMachine("agent-v10-cd", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: now - 600_000,
        triggeredAt: now,
        cycleId: "cycle-v10-cd",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async () => {
            throw new Error("cooldown should block order");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(cooledResult.machine.context.outcome).toBe("NO_ACTION");

      // 2) Après cooldown (> 15 min) : ouverture confirmée ET paperProtection initialisé dès T+0 !
      const openResult = await runTradingCycle({
        agentId: "agent-v10-open",
        configuration: config,
        machine: readyMachine("agent-v10-open", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: now - 1_200_000,
        triggeredAt: now,
        cycleId: "cycle-v10-open",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(openResult.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(openResult.portfolio.positionQuantity).toBeGreaterThan(0);
      expect(openResult.machine.context.paperProtection).not.toBeNull();
      expect(openResult.machine.context.paperProtection?.side).toBe("LONG");
      expect(openResult.machine.context.paperProtection?.averagePrice).toBeCloseTo(
        openResult.portfolio.averagePrice,
      );
      expect(openResult.artifacts?.paperProtection).toEqual(
        openResult.machine.context.paperProtection,
      );

      // 3) Amendement v11 (INV-AR15) : un altcoin (SOL-USD) est bloqué à l'achat si le leader BTC-USD est baissier (emaFast < emaSlow, rsi < 48)
      const solParsed = parseAgentConfiguration({
        ...config,
        productId: "SOL-USD",
      });
      if (!solParsed.ok) throw new Error("invalid SOL config");
      const solConfig = solParsed.value;
      const solCandles: readonly Candle[] = candles.map((c) => ({ ...c }));
      const blockedByBtc = await runTradingCycle({
        agentId: "agent-v11-sol-btc-block",
        configuration: solConfig,
        machine: readyMachine("agent-v11-sol-btc-block", solConfig.strategyIds),
        artifacts: null,
        previousIndicators: null,
        leaderIndicators: {
          ...openResult.previousIndicators!,
          rsi: 38,
          emaFast: 59_200,
          emaSlow: 59_600,
        },
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: now - 1_200_000,
        triggeredAt: now,
        cycleId: "cycle-v11-sol-btc-block",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: solConfig.productId,
              timeframe: solConfig.timeframe,
              candles: solCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async () => {
            throw new Error("BTC leader filter should block altcoin BUY");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(blockedByBtc.machine.context.outcome).toBe("NO_ACTION");

      // 4) Amendement v12 (INV-AR18) : rejette un faux breakout 5m à mèche haute de rejet (closePos < 0.65)
      const wickFakeoutCandles: readonly Candle[] = candles.map((c, idx) =>
        idx === candles.length - 1
          ? {
              ...c,
              open: 100.35,
              high: 100.85,
              low: 100.25,
              close: 100.41, // closePos = (100.41 - 100.25) / 0.60 = 0.267 < 0.65
            }
          : c,
      );
      const blockedFakeout = await runTradingCycle({
        agentId: "agent-v12-bo-fakeout",
        configuration: config,
        machine: readyMachine("agent-v12-bo-fakeout", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: now - 1_200_000,
        triggeredAt: now,
        cycleId: "cycle-v12-bo-fakeout",
        now: () => now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: wickFakeoutCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () => ok({ issuedAt: now, expiresAt: now + 60_000 }),
          submitOrder: async () => {
            throw new Error("wick fakeout breakout should be rejected");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(blockedFakeout.machine.context.outcome).toBe("NO_ACTION");

      // 5) Amendement v12 (INV-AR17) : un altcoin (XRP-USD) en SHORT ouvert sort proprement en LIMIT (PAPER_LEADER_REVERSAL)
      // lorsque BTC-USD bascule en impulsion haussière forte (emaFast > emaSlow, rsi >= 58, plusDi > minusDi * 1.25)
      const xrpParsed = parseAgentConfiguration({
        ...config,
        productId: "XRP-USD",
      });
      if (!xrpParsed.ok) throw new Error("invalid XRP config");
      const xrpConfig = xrpParsed.value;
      const xrpFlatCandles: readonly Candle[] = Array.from(
        { length: 22 },
        (_, idx) => ({
          start: idx * 300_000,
          open: 1.0,
          high: 1.001,
          low: 0.999,
          close: 1.0, // ni SL (1.005) ni TP (0.9895) ne sont touchés
          volume: 100,
        }),
      );
      const xrpNow = xrpFlatCandles.at(-1)!.start + 300_000;
      const leaderExitIntents: OrderIntent[] = [];
      const xrpLeaderExit = await runTradingCycle({
        agentId: "agent-v12-xrp-leader-exit",
        configuration: xrpConfig,
        machine: readyMachine(
          "agent-v12-xrp-leader-exit",
          xrpConfig.strategyIds,
        ),
        artifacts: null,
        previousIndicators: null,
        leaderIndicators: {
          ...openResult.previousIndicators!,
          rsi: 62,
          emaFast: 60_250,
          emaSlow: 59_900,
          plusDi: 32,
          minusDi: 18,
        },
        portfolio: { cash: 10_500, positionQuantity: -500, averagePrice: 1.0 },
        dailyPnl: 0,
        lastTradeAt: xrpNow - 900_000,
        triggeredAt: xrpNow,
        cycleId: "cycle-v12-xrp-leader-exit",
        now: () => xrpNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * 1.0,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: xrpConfig.productId,
              timeframe: xrpConfig.timeframe,
              candles: xrpFlatCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: xrpNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            leaderExitIntents.push(intent);
            return ok(undefined);
          },
          authorize: async () =>
            ok({ issuedAt: xrpNow, expiresAt: xrpNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...xrpConfig.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(xrpLeaderExit.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(xrpLeaderExit.portfolio.positionQuantity).toBe(0);
      expect(leaderExitIntents[0]?.side).toBe("BUY");
      expect(leaderExitIntents[0]?.type).toBe("LIMIT");
    });

    const wilderBreakoutConfig = () => {
      const config = fiveMinuteBreakoutConfig();
      const v13Parsed = parseAgentConfiguration({
        ...config,
        indicators: {
          ...config.indicators,
          rsiMode: "WILDER",
          trendStrengthPeriod: 3,
          adxWarmupMultiplier: 2,
        },
      });
      if (!v13Parsed.ok) throw new Error("invalid v13 config");
      return v13Parsed.value;
    };

    it("autorise un short en cascade entre 24 et 34 de RSI et bloque la capitulation sous 24 (INV-AR19)", async () => {
      const v13Config = wilderBreakoutConfig();
      const cascadeCloses = [
        100, 100.3, 99.9, 100.2, 99.8, 100.2, 99.8, 100.1, 99.9, 100.2,
        99.9, 100.1, 99.8, 100.0, 99.8, 99.6, 99.4, 99.25, 99.1, 98.95, 98.8,
        98.55,
      ];
      const cascadeCandles: readonly Candle[] = cascadeCloses.map(
        (close, idx) => ({
          start: idx * 300_000,
          open: close + 0.12,
          high: close + 0.15,
          low: close - 0.05,
          close,
          volume: 25,
        }),
      );
      const cascadeNow = cascadeCandles.at(-1)!.start + 300_000;
      const cascadeOpen = await runTradingCycle({
        agentId: "agent-v13-cascade-short",
        configuration: v13Config,
        machine: readyMachine("agent-v13-cascade-short", v13Config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: cascadeNow - 1_200_000,
        triggeredAt: cascadeNow,
        cycleId: "cycle-v13-cascade-short",
        now: () => cascadeNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: v13Config.productId,
              timeframe: v13Config.timeframe,
              candles: cascadeCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: cascadeNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: cascadeNow, expiresAt: cascadeNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...v13Config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(cascadeOpen.artifacts?.indicators?.rsi).toBeLessThan(34);
      expect(cascadeOpen.artifacts?.indicators?.rsi).toBeGreaterThanOrEqual(24);
      expect(cascadeOpen.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(cascadeOpen.portfolio.positionQuantity).toBeLessThan(0);

      // Capitulation extrême (RSI < 24) reste bloquée même sous ADX = 100
      const capitulationCandles: readonly Candle[] = cascadeCandles.map(
        (c, idx) =>
          idx === cascadeCandles.length - 1
            ? { ...c, low: 96.8, close: 96.9 }
            : c,
      );
      const blockedCapitulation = await runTradingCycle({
        agentId: "agent-v13-capitulation-block",
        configuration: v13Config,
        machine: readyMachine(
          "agent-v13-capitulation-block",
          v13Config.strategyIds,
        ),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: cascadeNow - 1_200_000,
        triggeredAt: cascadeNow,
        cycleId: "cycle-v13-capitulation-block",
        now: () => cascadeNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: v13Config.productId,
              timeframe: v13Config.timeframe,
              candles: capitulationCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: cascadeNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: cascadeNow, expiresAt: cascadeNow + 60_000 }),
          submitOrder: async () => {
            throw new Error("extreme capitulation RSI < 24 should remain blocked");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(blockedCapitulation.artifacts?.indicators?.rsi).toBeLessThan(24);
      expect(blockedCapitulation.machine.context.outcome).toBe("NO_ACTION");
    });

    const ema60BreakoutFixture = () => {
      const v13Config = wilderBreakoutConfig();
      const v14Parsed = parseAgentConfiguration({
        ...v13Config,
        candleLimit: 65,
        indicators: {
          ...v13Config.indicators,
          trendStrengthPeriod: 4,
        },
      });
      if (!v14Parsed.ok) throw new Error("invalid v14 config");
      const v14Config = v14Parsed.value;

      const negLag6Closes = [
        ...Array.from({ length: 45 }, (_, idx) => 102.0 - idx * 0.05),
        ...Array.from(
          { length: 17 },
          (_, idx) => 99.78 + (idx % 2 === 0 ? 0.14 : -0.14),
        ),
        100.05,
        100.25,
        100.62,
      ];
      const negLag6Candles: readonly Candle[] = negLag6Closes.map(
        (close, idx) => ({
          start: idx * 300_000,
          open: idx === negLag6Closes.length - 1 ? 100.28 : close - 0.02,
          high:
            idx === negLag6Closes.length - 1
              ? 100.65
              : idx >= 44
                ? Math.min(100.3, close + 0.12)
                : close + 0.12,
          low: idx === negLag6Closes.length - 1 ? 100.25 : close - 0.12,
          close,
          volume: 25,
        }),
      );
      const v14Now = negLag6Candles.at(-1)!.start + 300_000;
      return { v14Config, negLag6Candles, v14Now };
    };

    it("bloque une cassure si l'EMA60 monte sur une bougie mais baisse sur 30 minutes (INV-AR20)", async () => {
      const { v14Config, negLag6Candles, v14Now } = ema60BreakoutFixture();
      const blockedByLag6Slope = await runTradingCycle({
        agentId: "agent-v14-lag6-block",
        configuration: v14Config,
        machine: readyMachine("agent-v14-lag6-block", v14Config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: v14Now - 1_200_000,
        triggeredAt: v14Now,
        cycleId: "cycle-v14-lag6-block",
        now: () => v14Now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: v14Config.productId,
              timeframe: v14Config.timeframe,
              candles: negLag6Candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: v14Now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: v14Now, expiresAt: v14Now + 60_000 }),
          submitOrder: async () => {
            throw new Error("negative 30m EMA60 slope should block BUY");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(blockedByLag6Slope.machine.context.outcome).toBe("NO_ACTION");
    });

    it("borne l'étirement d'une cassure à 60 bps quand l'ADX est inférieur à 32 (INV-AR21)", async () => {
      const { v14Config, v14Now } = ema60BreakoutFixture();
      const makeBoxCandles = (finalClose: number): readonly Candle[] => {
        const boxCloses = [
          ...Array.from(
            { length: 45 },
            (_, idx) => 100 + (idx % 2 === 0 ? 0.15 : -0.15),
          ),
          100.0,
          100.1,
          99.95,
          100.2,
          100.05,
          100.28,
          100.12,
          100.34,
          100.18,
          100.38,
          100.22,
          100.42,
          100.26,
          100.46,
          100.3,
          100.5,
          100.35,
          100.52,
          100.55,
          finalClose,
        ];
        return boxCloses.map((close, idx) => ({
          start: idx * 300_000,
          open: idx === boxCloses.length - 1 ? 100.55 : close - 0.03,
          high:
            idx === boxCloses.length - 1
              ? finalClose + 0.03
              : Math.min(100.6, close + 0.15),
          low: idx === boxCloses.length - 1 ? 100.5 : close - 0.15,
          close,
          volume: 25,
        }));
      };

      // Étirement +54 bps (<= 60 bps) avec pente 30 min positive → ORDER_CONFIRMED
      const allowedFreshBreakout = await runTradingCycle({
        agentId: "agent-v14-box-fresh",
        configuration: v14Config,
        machine: readyMachine("agent-v14-box-fresh", v14Config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: v14Now - 1_200_000,
        triggeredAt: v14Now,
        cycleId: "cycle-v14-box-fresh",
        now: () => v14Now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: v14Config.productId,
              timeframe: v14Config.timeframe,
              candles: makeBoxCandles(100.72),
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: v14Now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: v14Now, expiresAt: v14Now + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...v14Config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(allowedFreshBreakout.machine.context.outcome).toBe(
        "ORDER_CONFIRMED",
      );

      // Étirement +71.4 bps (> 60 bps) sous ADX < 32 → bloqué par plafond anti-boîte (INV-AR21)
      const blockedStretchedBox = await runTradingCycle({
        agentId: "agent-v14-box-stretched",
        configuration: v14Config,
        machine: readyMachine("agent-v14-box-stretched", v14Config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: v14Now - 1_200_000,
        triggeredAt: v14Now,
        cycleId: "cycle-v14-box-stretched",
        now: () => v14Now,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: v14Config.productId,
              timeframe: v14Config.timeframe,
              candles: makeBoxCandles(100.9),
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: v14Now + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: v14Now, expiresAt: v14Now + 60_000 }),
          submitOrder: async () => {
            throw new Error("stretched >60bps box entry should be blocked");
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(blockedStretchedBox.machine.context.outcome).toBe("NO_ACTION");
    });

    it("INV-PSP1 : mèche SL post-entrée déclenche PAPER_STOP_LOSS en MARKET (LONG & SHORT) même si close rebondit", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["rsi-reversion"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 6,
        intervalSeconds: 300,
        maxMarketStalenessMs: 360_000,
        broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 150,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      const baseCandles: readonly Candle[] = [100, 100, 100, 100, 100].map(
        (close, index) => ({
          start: index * 300_000,
          open: close,
          high: close + 0.05,
          low: close - 0.05,
          close,
          volume: 10,
        }),
      );

      // 1) LONG @ 100 (SL = 99.5) : mèche basse à 99.4, mais close rebondit à 100.1
      const longCandles: readonly Candle[] = [
        ...baseCandles,
        {
          start: 5 * 300_000,
          open: 100,
          high: 100.2,
          low: 99.4,
          close: 100.1,
          volume: 10,
        },
      ];
      const longNow = longCandles.at(-1)!.start + 300_000;
      const longOrders: OrderIntent[] = [];
      const longRes = await runTradingCycle({
        agentId: "agent-psp1-long-wick-sl",
        configuration: config,
        machine: readyMachine("agent-psp1-long-wick-sl", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: longNow,
        cycleId: "cycle-psp1-long-wick-sl",
        now: () => longNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: longCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: longNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            longOrders.push(intent);
            return ok(undefined);
          },
          authorize: async () =>
            ok({ issuedAt: longNow, expiresAt: longNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(longRes.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(longOrders[0]?.side).toBe("SELL");
      expect(longOrders[0]?.type).toBe("MARKET");
      expect(longOrders[0]?.limitPrice).toBeNull();

      // 2) SHORT @ 100 (SL = 100.5) : mèche haute à 100.6, mais close rebondit à 99.9
      const shortCandles: readonly Candle[] = [
        ...baseCandles,
        {
          start: 5 * 300_000,
          open: 100,
          high: 100.6,
          low: 99.8,
          close: 99.9,
          volume: 10,
        },
      ];
      const shortNow = shortCandles.at(-1)!.start + 300_000;
      const shortOrders: OrderIntent[] = [];
      const shortRes = await runTradingCycle({
        agentId: "agent-psp1-short-wick-sl",
        configuration: config,
        machine: readyMachine("agent-psp1-short-wick-sl", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 11_000, positionQuantity: -10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: shortNow,
        cycleId: "cycle-psp1-short-wick-sl",
        now: () => shortNow,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: shortCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: shortNow + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            shortOrders.push(intent);
            return ok(undefined);
          },
          authorize: async () =>
            ok({ issuedAt: shortNow, expiresAt: shortNow + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(shortRes.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(shortOrders[0]?.side).toBe("BUY");
      expect(shortOrders[0]?.type).toBe("MARKET");
      expect(shortOrders[0]?.limitPrice).toBeNull();
    });

    it("INV-PSP1 (worst-case-first) : si SL et TP sont touchés sur la même bougie post-entrée, SL gagne en MARKET", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["rsi-reversion"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 6,
        intervalSeconds: 300,
        maxMarketStalenessMs: 360_000,
        broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
        indicators: {
          rsiPeriod: 5,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 150,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      const baseCandles: readonly Candle[] = [100, 100, 100, 100, 100].map(
        (close, index) => ({
          start: index * 300_000,
          open: close,
          high: close + 0.05,
          low: close - 0.05,
          close,
          volume: 10,
        }),
      );
      // LONG @ 100 : SL = 99.5, TP = 101.05 — bougie whipsaw qui touche SL (low=99.4) ET TP (high=101.3, close=101.2)
      const whipsawCandles: readonly Candle[] = [
        ...baseCandles,
        {
          start: 5 * 300_000,
          open: 100,
          high: 101.3,
          low: 99.4,
          close: 101.2,
          volume: 10,
        },
      ];
      const nowMs = whipsawCandles.at(-1)!.start + 300_000;
      const orders: OrderIntent[] = [];
      const res = await runTradingCycle({
        agentId: "agent-psp1-whipsaw",
        configuration: config,
        machine: readyMachine("agent-psp1-whipsaw", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 9_000, positionQuantity: 10, averagePrice: 100 },
        dailyPnl: 0,
        lastTradeAt: 0,
        triggeredAt: nowMs,
        cycleId: "cycle-psp1-whipsaw",
        now: () => nowMs,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash + p.positionQuantity * p.averagePrice,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles: whipsawCandles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: nowMs + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async (_id, intent) => {
            orders.push(intent);
            return ok(undefined);
          },
          authorize: async () =>
            ok({ issuedAt: nowMs, expiresAt: nowMs + 60_000 }),
          submitOrder: async (intent, _r, _a, price, p, at) => {
            const executed = executePaperOrder(p, intent, price, at, {
              ...config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return {
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            };
          },
          reconcileOrder: async () => {
            throw new Error("no reconcile expected");
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(orders[0]?.side).toBe("SELL");
      expect(orders[0]?.type).toBe("MARKET");
      expect(orders[0]?.limitPrice).toBeNull();
    });

    it("INV-PSP7 : reconcilingOrder CONFIRMED en paper positionAware met à jour paperProtection", async () => {
      const parsed = parseAgentConfiguration({
        productId: "BTC-USD",
        timeframe: "FIVE_MINUTE",
        strategyIds: ["breakout"],
        strategyOptions: { positionAware: true },
        executionStyle: "LIMIT_PASSIVE",
        candleLimit: 25,
        intervalSeconds: 300,
        maxMarketStalenessMs: 420_000,
        maxDecisionNotional: 1_000,
        broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
        indicators: {
          rsiPeriod: 14,
          emaFastPeriod: 3,
          emaSlowPeriod: 5,
          atrPeriod: 3,
          historicalVolatilityPeriod: 2,
          momentumPeriod: 1,
          returnPeriods: [1],
          vwapPeriod: 2,
          relativeVolumePeriod: 1,
          volumeSpikeThreshold: 2,
          volumeTrendPeriod: 2,
          trendStrengthPeriod: 1,
        },
        risk: {
          maxOrderNotional: 2_000,
          maxPositionNotional: 10_000,
          maxGrossExposure: 20_000,
          maxDailyLoss: 1_000,
          cooldownMs: 0,
          stopLossBps: 50,
          takeProfitBps: 180,
        },
      });
      if (!parsed.ok) throw new Error("invalid config");
      const config = parsed.value;
      const closes = [
        100, 100.2, 99.8, 100.1, 99.9, 100.2, 99.8, 100.1, 99.9, 100.2,
        99.8, 100.1, 99.9, 100.2, 99.8, 100.1, 99.9, 100.2, 99.8, 100.1,
        100.0, 100.5,
      ];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: index === closes.length - 1 ? 100.1 : close - 0.05,
        high: index === closes.length - 1 ? 100.55 : Math.min(100.4, close + 0.2),
        low: index === closes.length - 1 ? 100.05 : close - 0.2,
        close,
        volume: 20,
      }));
      const nowMs = candles.at(-1)!.start + 300_000;
      const lastClose = candles.at(-1)!.close;
      let reconciled = false;
      const res = await runTradingCycle({
        agentId: "agent-psp7-reconcile",
        configuration: config,
        machine: readyMachine("agent-psp7-reconcile", config.strategyIds),
        artifacts: null,
        previousIndicators: null,
        portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
        dailyPnl: 0,
        lastTradeAt: null,
        triggeredAt: nowMs,
        cycleId: "cycle-psp7-reconcile",
        now: () => nowMs,
        triggerAlarm: true,
        effects: {
          reconcileAccount: async (p, observedAt) =>
            ok({
              snapshotId: `s:${observedAt}`,
              observedAt,
              portfolio: p,
              accountEquity: p.cash,
              otherExposureNotional: 0,
            }),
          fetchMarketData: async () =>
            ok({
              productId: config.productId,
              timeframe: config.timeframe,
              candles,
              source: "coinbase",
              cached: false,
            }),
          ensureSchedule: async () => ok({ nextWakeAt: nowMs + 300_000 }),
          checkpoint: async () => ok(undefined),
          persistMachine: async () => undefined,
          persistOrderIntent: async () => ok(undefined),
          authorize: async () =>
            ok({ issuedAt: nowMs, expiresAt: nowMs + 60_000 }),
          submitOrder: async () => ({
            status: "UNKNOWN",
            error: {
              phase: "execution",
              code: "ORDER_OUTCOME_UNKNOWN",
              retryable: true,
            },
          }),
          reconcileOrder: async (intent, _r, p) => {
            reconciled = true;
            const executed = executePaperOrder(p, intent, lastClose, nowMs, {
              ...config.broker,
              allowShort: true,
            });
            if (!executed.ok) throw new Error(executed.error.code);
            return ok({
              status: "CONFIRMED",
              exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
              fill: executed.value.trade.fill,
              portfolio: executed.value.portfolio,
            });
          },
          cancelCurrentEffect: async () => ok(undefined),
          persistCycle: async () => ok(undefined),
        },
      });
      expect(reconciled).toBe(true);
      expect(res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(res.artifacts?.paperProtection).not.toBeNull();
      expect(res.artifacts?.paperProtection?.side).toBe("LONG");
      const expectedAveragePrice = lastClose * (1 + 1 / 10_000);
      expect(res.artifacts?.paperProtection?.averagePrice).toBeCloseTo(
        expectedAveragePrice,
        4,
      );
      // Plafond TP 5m (105 bps) appliqué via resolveEffectivePaperProtectionRisk
      expect(res.artifacts?.paperProtection?.takeProfitPrice).toBeCloseTo(
        expectedAveragePrice * (1 + 105 / 10_000),
        4,
      );
    });

    it("INV-PSP11/13 : atrAdaptiveMode + riskBudgetEquityRatio lèvent le plafond basse confiance dans runTradingCycle", async () => {
      const closes = [
        100, 100.1, 99.9, 100.05, 99.95, 100.1, 99.9, 100.05, 99.95, 100.1,
        99.9, 100.05, 99.95, 100.1, 99.9, 100.05, 99.95, 100.1, 99.9, 100.05,
        100.0, 100.22,
      ];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: index === closes.length - 1 ? 100.05 : close - 0.02,
        high: index === closes.length - 1 ? 100.23 : Math.min(100.15, close + 0.05),
        low: index === closes.length - 1 ? 100.0 : close - 0.1,
        close,
        volume: 20,
      }));
      const nowMs = candles.at(-1)!.start + 300_000;
      const lastClose = candles.at(-1)!.close;

      const runWithAdaptive = async (atrAdaptiveMode: boolean) => {
        const parsed = parseAgentConfiguration({
          productId: "BTC-USD",
          timeframe: "FIVE_MINUTE",
          strategyIds: ["breakout"],
          strategyOptions: {
            positionAware: true,
            atrAdaptiveMode,
            riskBudgetEquityRatio: 0.003,
          },
          executionStyle: "MARKET",
          candleLimit: 25,
          intervalSeconds: 300,
          maxMarketStalenessMs: 420_000,
          maxDecisionNotional: 5_000,
          sizingPolicy: {
            type: "TARGET_SIGNAL_NOTIONAL",
            targetSignalNotional: 4_000,
            confidenceCalibration: "POWER_QUARTER",
          },
          broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
          indicators: {
            rsiPeriod: 14,
            emaFastPeriod: 3,
            emaSlowPeriod: 5,
            atrPeriod: 3,
            historicalVolatilityPeriod: 2,
            momentumPeriod: 1,
            returnPeriods: [1],
            vwapPeriod: 2,
            relativeVolumePeriod: 1,
            volumeSpikeThreshold: 2,
            volumeTrendPeriod: 2,
            trendStrengthPeriod: 1,
          },
          risk: {
            maxOrderNotional: 5_000,
            maxPositionNotional: 10_000,
            maxGrossExposure: 20_000,
            maxDailyLoss: 1_000,
            cooldownMs: 0,
            stopLossBps: 100,
            takeProfitBps: 300,
          },
        });
        if (!parsed.ok) throw new Error(`invalid config: ${parsed.error.code}`);
        const config = parsed.value;
        const orders: OrderIntent[] = [];
        const res = await runTradingCycle({
          agentId: `agent-atr-${String(atrAdaptiveMode)}`,
          configuration: config,
          machine: readyMachine(`agent-atr-${String(atrAdaptiveMode)}`, config.strategyIds),
          artifacts: null,
          previousIndicators: null,
          portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
          dailyPnl: 0,
          lastTradeAt: null,
          triggeredAt: nowMs,
          cycleId: `cycle-atr-${String(atrAdaptiveMode)}`,
          now: () => nowMs,
          triggerAlarm: true,
          effects: {
            reconcileAccount: async (p, observedAt) =>
              ok({
                snapshotId: `s:${observedAt}`,
                observedAt,
                portfolio: p,
                accountEquity: p.cash,
                otherExposureNotional: 0,
              }),
            fetchMarketData: async () =>
              ok({
                productId: config.productId,
                timeframe: config.timeframe,
                candles,
                source: "coinbase",
                cached: false,
              }),
            ensureSchedule: async () => ok({ nextWakeAt: nowMs + 300_000 }),
            checkpoint: async () => ok(undefined),
            persistMachine: async () => undefined,
            persistOrderIntent: async (_id, intent) => {
              orders.push(intent);
              return ok(undefined);
            },
            authorize: async () =>
              ok({ issuedAt: nowMs, expiresAt: nowMs + 60_000 }),
            submitOrder: async (intent, _r, _a, price, p, at) => {
              const executed = executePaperOrder(p, intent, price, at, {
                ...config.broker,
                allowShort: true,
              });
              if (!executed.ok) throw new Error(executed.error.code);
              return {
                status: "CONFIRMED",
                exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
                fill: executed.value.trade.fill,
                portfolio: executed.value.portfolio,
              };
            },
            reconcileOrder: async () => {
              throw new Error("no reconcile expected");
            },
            cancelCurrentEffect: async () => ok(undefined),
            persistCycle: async () => ok(undefined),
          },
        });
        return { res, orders };
      };

      const baseline = await runWithAdaptive(false);
      const adaptive = await runWithAdaptive(true);
      expect(baseline.res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(adaptive.res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      const baselineNotional = (baseline.orders[0]?.quantity ?? 0) * lastClose;
      const adaptiveNotional = (adaptive.orders[0]?.quantity ?? 0) * lastClose;
      expect(baselineNotional).toBeLessThan(1_000);
      expect(adaptiveNotional).toBeGreaterThan(2_000);
      expect(adaptiveNotional).toBeGreaterThan(baselineNotional * 2);
    });

    it("INV-PSP14 : n'applique jamais le budget de risque paper en mode live même si riskBudgetEquityRatio est configuré", async () => {
      const closes = [
        100, 100.1, 99.9, 100.05, 99.95, 100.1, 99.9, 100.05, 99.95, 100.1,
        99.9, 100.05, 99.95, 100.1, 99.9, 100.05, 99.95, 100.1, 99.9, 100.05,
        100.0, 105.0,
      ];
      const candles: readonly Candle[] = closes.map((close, index) => ({
        start: index * 300_000,
        open: index === closes.length - 1 ? 100.05 : close - 0.02,
        high: index === closes.length - 1 ? 105.5 : Math.min(100.15, close + 0.05),
        low: index === closes.length - 1 ? 100.0 : close - 0.1,
        close,
        volume: index === closes.length - 1 ? 500 : 100,
      }));
      const nowMs = candles.at(-1)!.start + 300_000;
      const lastClose = candles.at(-1)!.close;

      const runForMode = async (executionMode: "paper" | "live") => {
        const parsed = parseAgentConfiguration({
          executionMode,
          productId: "BTC-USD",
          timeframe: "FIVE_MINUTE",
          strategyIds: ["breakout"],
          strategyOptions: {
            positionAware: false,
            atrAdaptiveMode: true,
            riskBudgetEquityRatio: 0.0006,
          },
          executionStyle: "MARKET",
          candleLimit: 25,
          intervalSeconds: 300,
          maxMarketStalenessMs: 420_000,
          maxDecisionNotional: 5_000,
          sizingPolicy: {
            type: "TARGET_SIGNAL_NOTIONAL",
            targetSignalNotional: 4_000,
            confidenceCalibration: "POWER_QUARTER",
          },
          broker: { feeBps: 6, slippageBps: 2, makerFeeBps: 1 },
          indicators: {
            rsiPeriod: 14,
            emaFastPeriod: 3,
            emaSlowPeriod: 5,
            atrPeriod: 3,
            historicalVolatilityPeriod: 2,
            momentumPeriod: 1,
            returnPeriods: [1],
            vwapPeriod: 2,
            relativeVolumePeriod: 1,
            volumeSpikeThreshold: 2,
            volumeTrendPeriod: 2,
            trendStrengthPeriod: 1,
          },
          risk: {
            maxOrderNotional: 5_000,
            maxPositionNotional: 10_000,
            maxGrossExposure: 20_000,
            maxDailyLoss: 1_000,
            cooldownMs: 0,
            stopLossBps: 100,
            takeProfitBps: 300,
          },
        });
        if (!parsed.ok) throw new Error(`invalid config: ${parsed.error.code}`);
        const config = parsed.value;
        const orders: OrderIntent[] = [];
        const res = await runTradingCycle({
          agentId: `agent-${executionMode}`,
          configuration: config,
          machine: readyMachine(`agent-${executionMode}`, config.strategyIds),
          artifacts: null,
          previousIndicators: null,
          portfolio: { cash: 10_000, positionQuantity: 0, averagePrice: 0 },
          dailyPnl: 0,
          lastTradeAt: null,
          triggeredAt: nowMs,
          cycleId: `cycle-${executionMode}`,
          now: () => nowMs,
          triggerAlarm: true,
          effects: {
            reconcileAccount: async (p, observedAt) =>
              ok({
                snapshotId: `s:${observedAt}`,
                observedAt,
                portfolio: p,
                accountEquity: p.cash,
                otherExposureNotional: 0,
              }),
            fetchMarketData: async () =>
              ok({
                productId: config.productId,
                timeframe: config.timeframe,
                candles,
                source: "coinbase",
                cached: false,
              }),
            ensureSchedule: async () => ok({ nextWakeAt: nowMs + 300_000 }),
            checkpoint: async () => ok(undefined),
            persistMachine: async () => undefined,
            persistOrderIntent: async (_id, intent) => {
              orders.push(intent);
              return ok(undefined);
            },
            authorize: async () =>
              ok({ issuedAt: nowMs, expiresAt: nowMs + 60_000 }),
            submitOrder: async (intent, _r, _a, price, p, at) => {
              const executed = executePaperOrder(p, intent, price, at, config.broker);
              if (!executed.ok) throw new Error(executed.error.code);
              return {
                status: "CONFIRMED",
                exchangeOrderId: executed.value.trade.fill.exchangeOrderId,
                fill: executed.value.trade.fill,
                portfolio: executed.value.portfolio,
              };
            },
            reconcileOrder: async () => {
              throw new Error("no reconcile expected");
            },
            cancelCurrentEffect: async () => ok(undefined),
            persistCycle: async () => ok(undefined),
          },
        });
        return { res, orders };
      };

      const paper = await runForMode("paper");
      const live = await runForMode("live");
      expect(paper.res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      expect(live.res.machine.context.outcome).toBe("ORDER_CONFIRMED");
      const paperNotional = (paper.orders[0]?.quantity ?? 0) * lastClose;
      const liveNotional = (live.orders[0]?.quantity ?? 0) * lastClose;
      // Paper cap: equity $10,000 * 6 bps / 100 bps SL = $600
      expect(paperNotional).toBeLessThanOrEqual(650);
      // Live ignores paper risk-budget sizing and keeps full native/capped signal sizing
      expect(liveNotional).toBeGreaterThan(1_200);
    });
  });
});
