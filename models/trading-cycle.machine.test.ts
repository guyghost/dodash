import { createActor } from "xstate";
import { describe, expect, it } from "vitest";

import { tradingCycleMachine } from "./trading-cycle.machine.js";
import type { TradingCycleEvent, WorkflowError } from "./trading-cycle.types.js";

const permission = { canControl: true, canTrade: true } as const;

const error = (
  phase: WorkflowError["phase"],
  code: WorkflowError["code"],
  retryable: boolean,
): WorkflowError => ({ phase, code, retryable });

const createTradingActor = () =>
  createActor(tradingCycleMachine, {
    input: { agentId: "btc-rsi", strategyIds: ["rsi-reversion"] },
  }).start();

const send = (
  actor: ReturnType<typeof createTradingActor>,
  ...events: TradingCycleEvent[]
) => {
  for (const event of events) {
    actor.send(event);
  }
};

const reachRisk = (actor: ReturnType<typeof createTradingActor>) => {
  send(
    actor,
    { type: "START_REQUESTED", permissions: permission },
    { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
    { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 10_000 },
    { type: "ACCOUNT_RECONCILED", snapshotId: "account-1" },
    {
      type: "MARKET_DATA_READY",
      snapshotId: "market-1",
      candleClosedAt: 9_500,
      evaluatedAt: 10_000,
    },
    { type: "INDICATORS_COMPUTED", indicatorsId: "indicators-1" },
    { type: "STRATEGIES_EVALUATED", signalsId: "signals-1" },
    {
      type: "ALLOCATION_COMPLETED",
      decisionId: "decision-1",
      orderCount: 1,
    },
  );
  expect(actor.getSnapshot().value).toBe("checkingRisk");
};

describe("tradingCycleMachine", () => {
  it("réconcilie le compte avant les données de marché et échoue fermé", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 10_000 },
    );

    expect(actor.getSnapshot().value).toBe("reconcilingAccount");
    actor.send({
      type: "ACCOUNT_RECONCILIATION_FAILED",
      error: error("reconciliation", "RECONCILIATION_FAILURE", false),
    });
    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("FAILED");
    expect(actor.getSnapshot().context.terminalFailure).toBe(false);
    expect(actor.getSnapshot().context.lastError?.code).toBe(
      "RECONCILIATION_FAILURE",
    );

    // Invariant (revue) : une panne d'inspection de compte n'arrête pas
    // l'agent — l'issue est persistée puis le cycle suivant est replanifié.
    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("scheduling");
    actor.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: 20_000 });
    expect(actor.getSnapshot().value).toBe("waiting");
  });

  it("replanifie après épuisement des retries de réconciliation de compte", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 10_000 },
    );
    for (let attempt = 0; attempt < 4; attempt += 1) {
      send(
        actor,
        {
          type: "ACCOUNT_RECONCILIATION_FAILED",
          error: error("reconciliation", "NETWORK_UNAVAILABLE", true),
        },
        { type: "RETRY_TIMER_ELAPSED" },
      );
    }
    actor.send({
      type: "ACCOUNT_RECONCILIATION_FAILED",
      error: error("reconciliation", "NETWORK_UNAVAILABLE", true),
    });

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("FAILED");
    expect(actor.getSnapshot().context.attempts.reconciliation).toBe(4);
    expect(actor.getSnapshot().context.terminalFailure).toBe(false);

    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("scheduling");
  });

  it("refuse un démarrage sans les deux permissions", () => {
    const actor = createTradingActor();

    actor.send({
      type: "START_REQUESTED",
      permissions: { canControl: true, canTrade: false },
    });

    expect(actor.getSnapshot().value).toBe("stopped");
    expect(actor.getSnapshot().context.lastError?.code).toBe(
      "TRADE_PERMISSION_REQUIRED",
    );
  });

  it("termine un cycle sans ordre et reprogramme le suivant", () => {
    const actor = createTradingActor();
    reachRisk(actor);

    send(actor, { type: "RISK_REJECTED" }, { type: "PERSIST_SUCCEEDED" });

    expect(actor.getSnapshot().value).toBe("scheduling");
    expect(actor.getSnapshot().context.outcome).toBe("RISK_REJECTED");
    expect(actor.getSnapshot().context.clientOrderId).toBeNull();
  });

  it("ignore une alarme dupliquée", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 10_000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account-1" },
      {
        type: "MARKET_DATA_READY",
        snapshotId: "market-1",
        candleClosedAt: 9_500,
        evaluatedAt: 10_000,
      },
      { type: "INDICATORS_COMPUTED", indicatorsId: "indicators-1" },
      { type: "STRATEGIES_EVALUATED", signalsId: "signals-1" },
      {
        type: "ALLOCATION_COMPLETED",
        decisionId: "decision-1",
        orderCount: 0,
      },
      { type: "PERSIST_SUCCEEDED" },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 20_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 20_000 },
    );

    expect(actor.getSnapshot().value).toBe("waiting");
    expect(actor.getSnapshot().context.lastError?.code).toBe("DUPLICATE_ALARM");
  });

  it("persiste NO_ACTION sans recalculer une bougie déjà traitée", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 10_000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account-1" },
      {
        type: "MARKET_DATA_READY",
        snapshotId: "market-1",
        candleClosedAt: 9_500,
        evaluatedAt: 10_000,
      },
      { type: "INDICATORS_COMPUTED", indicatorsId: "indicators-1" },
      { type: "STRATEGIES_EVALUATED", signalsId: "signals-1" },
      {
        type: "ALLOCATION_COMPLETED",
        decisionId: "decision-1",
        orderCount: 0,
      },
      { type: "PERSIST_SUCCEEDED" },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 20_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-2", triggeredAt: 20_000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account-2" },
      {
        type: "MARKET_DATA_READY",
        snapshotId: "market-1-again",
        candleClosedAt: 9_500,
        evaluatedAt: 20_000,
      },
    );

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("NO_ACTION");
    expect(actor.getSnapshot().context.indicatorsId).toBeNull();
    expect(actor.getSnapshot().context.marketAdmission).toBeNull();
  });

  it("rejette les données périmées avant tout calcul", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-1", triggeredAt: 200_000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account-1" },
      {
        type: "MARKET_DATA_READY",
        snapshotId: "stale-market",
        candleClosedAt: 1,
        evaluatedAt: 200_000,
      },
    );

    expect(actor.getSnapshot().value).toBe("retryingMarketData");
    expect(actor.getSnapshot().context.marketSnapshotId).toBeNull();
    expect(actor.getSnapshot().context.marketAdmission).toBeNull();
    expect(actor.getSnapshot().context.lastError?.code).toBe(
      "STALE_MARKET_DATA",
    );
  });

  it("replanifie sans calcul après épuisement des retries de fraîcheur", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      { type: "ALARM_FIRED", cycleId: "cycle-stale", triggeredAt: 200_000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account-1" },
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      send(
        actor,
        {
          type: "MARKET_DATA_READY",
          snapshotId: `stale-${attempt}`,
          candleClosedAt: 1,
          evaluatedAt: 200_000,
        },
        { type: "RETRY_TIMER_ELAPSED" },
      );
    }
    actor.send({
      type: "MARKET_DATA_READY",
      snapshotId: "stale-final",
      candleClosedAt: 1,
      evaluatedAt: 200_000,
    });

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("NO_ACTION");
    expect(actor.getSnapshot().context.indicatorsId).toBeNull();

    send(
      actor,
      { type: "PERSIST_SUCCEEDED" },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 300_000 },
    );
    expect(actor.getSnapshot().value).toBe("waiting");
  });

  describe("fraîcheur à l'évaluation d'un cycle repris", () => {
    const close = Date.UTC(2026, 8, 30);
    const triggeredAt = close + 65_000;
    const deadline = close + 7_200_000;
    const resumedActor = () => {
      const actor = createActor(tradingCycleMachine, {
        input: { agentId: "audit-paper", strategyIds: ["rsi-reversion"], maxMarketStalenessMs: 7_200_000 },
      }).start();
      send(actor,
        { type: "START_REQUESTED", permissions: permission },
        { type: "SCHEDULE_SUCCEEDED", nextWakeAt: triggeredAt },
        { type: "ALARM_FIRED", cycleId: "cycle-resumed", triggeredAt },
        { type: "ACCOUNT_RECONCILED", snapshotId: "account" },
        { type: "MARKET_DATA_FAILED", error: error("market-data", "RATE_LIMITED", true) },
        { type: "RETRY_TIMER_ELAPSED" },
      );
      return actor;
    };

    it.each([
      [deadline - 1, "computingIndicators"],
      [deadline, "computingIndicators"],
      [deadline + 1, "retryingMarketData"],
      [deadline + 61_000, "retryingMarketData"],
    ])("évaluation à %s : %s", (evaluatedAt, phase) => {
      const actor = resumedActor();
      actor.send({ type: "MARKET_DATA_READY", snapshotId: "market", candleClosedAt: close, evaluatedAt });
      expect(actor.getSnapshot().value).toBe(phase);
      expect(actor.getSnapshot().context.lastDecisionCandleClosedAt).toBe(
        phase === "computingIndicators" ? close : null,
      );
      actor.stop();
    });

    it.each([NaN, Infinity, -1, triggeredAt - 1, triggeredAt + 0.5])(
      "refuse une horloge invalide ou régressive : %s", (evaluatedAt) => {
        const actor = resumedActor();
        actor.send({ type: "MARKET_DATA_READY", snapshotId: "market", candleClosedAt: close, evaluatedAt });
        expect(actor.getSnapshot().value).toBe("retryingMarketData");
        actor.stop();
      },
    );

    it("refuse un événement legacy sans instant d'évaluation", () => {
      const actor = resumedActor();
      const event = { type: "MARKET_DATA_READY" as const, snapshotId: "legacy", candleClosedAt: close, evaluatedAt: triggeredAt };
      Reflect.deleteProperty(event, "evaluatedAt");
      actor.send(event);
      expect(actor.getSnapshot().value).toBe("retryingMarketData");
      actor.stop();
    });

    it.each([close, close + 86_400_000])("ne transfère pas le cycle vers le lendemain (close %s)", (candleClosedAt) => {
      const actor = resumedActor();
      actor.send({ type: "MARKET_DATA_READY", snapshotId: "next-day", candleClosedAt, evaluatedAt: close + 86_460_000 });
      expect(actor.getSnapshot().value).toBe("retryingMarketData");
      expect(actor.getSnapshot().context.lastDecisionCandleClosedAt).toBeNull();
      actor.stop();
    });
  });

  it("persiste l’intention avant d’autoriser la soumission", () => {
    const actor = createTradingActor();
    reachRisk(actor);

    expect(actor.getSnapshot().context.marketAdmission).toEqual({
      cycleId: "cycle-1", candleClosedAt: 9_500, evaluatedAt: 10_000,
    });

    actor.send({ type: "RISK_APPROVED" });
    expect(actor.getSnapshot().value).toBe("persistingOrderIntent");

    actor.send({
      type: "AUTHORIZATION_READY",
      issuedAt: 10_000,
      expiresAt: 130_000,
    });
    expect(actor.getSnapshot().value).toBe("persistingOrderIntent");

    actor.send({
      type: "ORDER_INTENT_PERSISTED",
      clientOrderId: "btc-rsi:cycle-1:0",
    });
    expect(actor.getSnapshot().value).toBe("authorizing");
  });

  it("réconcilie une issue inconnue et s’arrête seulement après persistance", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      {
        type: "ORDER_INTENT_PERSISTED",
        clientOrderId: "btc-rsi:cycle-1:0",
      },
      { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 130_000 },
      {
        type: "ORDER_OUTCOME_UNKNOWN",
        error: error("execution", "ORDER_OUTCOME_UNKNOWN", true),
      },
      { type: "STOP_REQUESTED", permissions: permission },
    );

    expect(actor.getSnapshot().value).toBe("reconcilingOrder");

    send(
      actor,
      { type: "ORDER_RECONCILED", exchangeOrderId: "order-42" },
      { type: "PERSIST_SUCCEEDED" },
    );

    expect(actor.getSnapshot().value).toBe("stopped");
    expect(actor.getSnapshot().context.outcome).toBe("ORDER_CONFIRMED");
  });

  it("persiste un échec terminal quand la protection post-fill a dû liquider", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      {
        type: "ORDER_INTENT_PERSISTED",
        clientOrderId: "btc-rsi:cycle-1:0",
      },
      { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 20_000 },
      {
        type: "ORDER_OUTCOME_UNKNOWN",
        error: error("execution", "ORDER_OUTCOME_UNKNOWN", true),
      },
      {
        type: "ORDER_PROTECTION_FAILED",
        exchangeOrderId: "exchange-1",
        error: error("reconciliation", "INVALID_RESPONSE", false),
      },
    );

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("FAILED");
    expect(actor.getSnapshot().context.exchangeOrderId).toBe("exchange-1");
    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("failed");
  });

  it("classe NO_ACTION une vente devenue inutile après déclenchement du bracket", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      {
        type: "ORDER_INTENT_PERSISTED",
        clientOrderId: "btc-rsi:cycle-1:0",
      },
      { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 20_000 },
      { type: "ORDER_NO_LONGER_NEEDED" },
    );

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("NO_ACTION");
    expect(actor.getSnapshot().context.orderMayBeInFlight).toBe(false);
  });

  it("borne la régénération d’une autorisation invalide", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      {
        type: "ORDER_INTENT_PERSISTED",
        clientOrderId: "btc-rsi:cycle-1:0",
      },
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      send(
        actor,
        { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 9_000 },
        { type: "RETRY_TIMER_ELAPSED" },
      );
    }
    actor.send({
      type: "AUTHORIZATION_READY",
      issuedAt: 10_000,
      expiresAt: 9_000,
    });

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("FAILED");
    expect(actor.getSnapshot().context.lastError?.code).toBe(
      "AUTHORIZATION_EXPIRED",
    );
  });

  it("fait passer le kill switch par annulation, persistance puis halted", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      {
        type: "KILL_SWITCH_ENGAGED",
        permissions: permission,
        controlId: "kill-1",
      },
    );

    expect(actor.getSnapshot().value).toBe("cancelling");

    send(actor, { type: "EFFECT_CANCELLED" }, { type: "PERSIST_SUCCEEDED" });

    expect(actor.getSnapshot().value).toBe("halted");
    expect(actor.getSnapshot().context.killCompleted).toBe(true);
    expect(actor.getSnapshot().context.outcome).toBe("CANCELLED");
  });

  it("réconcilie l'ordre en vol puis exécute le kill avant halted", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      {
        type: "ORDER_INTENT_PERSISTED",
        clientOrderId: "btc-rsi:cycle-1:0",
      },
      { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 20_000 },
    );
    expect(actor.getSnapshot().value).toBe("submittingOrder");

    actor.send({
      type: "KILL_SWITCH_ENGAGED",
      permissions: permission,
      controlId: "kill-in-flight",
    });
    expect(actor.getSnapshot().value).toBe("reconcilingOrder");
    actor.send({ type: "ORDER_RECONCILED", exchangeOrderId: "exchange-1" });
    expect(actor.getSnapshot().value).toBe("persisting");

    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("cancelling");
    expect(actor.getSnapshot().context.killCompleted).toBe(false);
    actor.send({ type: "EFFECT_CANCELLED" });
    expect(actor.getSnapshot().context.killCompleted).toBe(true);
    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("halted");
  });

  it("ne peut pas atteindre halted quand le kill switch échoue", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      {
        type: "KILL_SWITCH_ENGAGED",
        permissions: permission,
        controlId: "kill-2",
      },
      {
        type: "EFFECT_CANCEL_FAILED",
        error: error("cancellation", "CANCELLATION_FAILURE", false),
      },
    );

    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.shutdownMode).toBe("kill-switch");
    expect(actor.getSnapshot().context.terminalFailure).toBe(true);
    expect(actor.getSnapshot().context.outcome).toBe("FAILED");

    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("failed");
  });

  it("ne reprogramme jamais tant que la persistance échoue", () => {
    const actor = createTradingActor();
    reachRisk(actor);
    actor.send({ type: "RISK_REJECTED" });

    actor.send({
      type: "PERSIST_FAILED",
      error: error("persistence", "PERSISTENCE_FAILURE", true),
    });

    expect(actor.getSnapshot().value).toBe("retryingPersistence");
    expect(actor.getSnapshot().context.attempts.persistence).toBe(1);
  });

  it("refuse les commandes de contrôle sans permission", () => {
    const actor = createTradingActor();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 2_000 },
      {
        type: "KILL_SWITCH_ENGAGED",
        permissions: { canControl: false, canTrade: true },
        controlId: "kill-denied",
      },
    );

    expect(actor.getSnapshot().value).toBe("waiting");
    expect(actor.getSnapshot().context.shutdownMode).toBe("none");
    expect(actor.getSnapshot().context.lastError?.code).toBe(
      "CONTROL_PERMISSION_REQUIRED",
    );
  });
});


describe("règlement passif du cycle paper", () => {
  const fetching = () => {
    const actor = createActor(tradingCycleMachine, {
      input: {
        agentId: "passive",
        strategyIds: [],
        lastDecisionCandleClosedAt: 990,
        retryLimits: { marketData: 1 },
      },
    }).start();
    send(
      actor,
      { type: "START_REQUESTED", permissions: permission },
      { type: "SCHEDULE_SUCCEEDED", nextWakeAt: 1000 },
      { type: "ALARM_FIRED", cycleId: "wake", triggeredAt: 1000 },
      { type: "ACCOUNT_RECONCILED", snapshotId: "account" },
    );
    return actor;
  };
  const submitting = () => {
    const actor = createTradingActor();
    reachRisk(actor);
    send(
      actor,
      { type: "RISK_APPROVED" },
      { type: "ORDER_INTENT_PERSISTED", clientOrderId: "limit" },
      { type: "AUTHORIZATION_READY", issuedAt: 10_000, expiresAt: 11_000 },
    );
    return actor;
  };
  const accepted = { type: "LIMIT_ACCEPTED", clientOrderId: "limit" } as const;
  const missing = {
    type: "MARKET_DATA_FAILED",
    error: error("market-data", "MISSING_EXECUTION_CANDLE", true),
  } as const;
  const reduction = {
    type: "PRIOR_STOP_REQUIRED",
    decisionId: "reduce-parent",
    snapshotId: "new-book",
    candleClosedAt: 990,
    evaluatedAt: 1000,
  } as const;

  it.each([false, true])("accepte uniquement la limite persistée, réponse perdue : %s", (lost) => {
    const actor = submitting();
    if (lost) {
      actor.send({
        type: "ORDER_OUTCOME_UNKNOWN",
        error: error("execution", "ORDER_OUTCOME_UNKNOWN", false),
      });
    }
    actor.send({ ...accepted, clientOrderId: "other" });
    expect(actor.getSnapshot().value).toBe(lost ? "reconcilingOrder" : "submittingOrder");
    send(actor, accepted, accepted);
    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context).toMatchObject({
      outcome: "ORDER_PENDING",
      orderMayBeInFlight: false,
      exchangeOrderId: null,
      authorizationExpiresAt: null,
      clientOrderId: "limit",
      attempts: { execution: 0 },
    });
    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("scheduling");
  });

  it.each([
    [{ type: "STOP_REQUESTED", permissions: permission }, "stopped"],
    [{ type: "KILL_SWITCH_ENGAGED", permissions: permission, controlId: "kill" }, "halted"],
    [{ type: "PERMISSION_REVOKED" }, "halted"],
  ] as const)("rapproche puis annule avant arrêt : %o", (command, target) => {
    const actor = submitting();
    actor.send(command);
    expect(actor.getSnapshot().value).toBe("reconcilingOrder");
    send(actor, accepted, { type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("cancelling");
    send(actor, { type: "EFFECT_CANCELLED" }, { type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe(target);
    expect(actor.getSnapshot().context.outcome).toBe("CANCELLED");
  });

  it("n’annule pas la limite sur commande refusée", () => {
    const actor = submitting();
    send(actor, accepted, { type: "STOP_REQUESTED", permissions: { canControl: false, canTrade: false } },
      { type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("scheduling");
    expect(actor.getSnapshot().context.outcome).toBe("ORDER_PENDING");
  });

  it("attend sans consommer de tentative ni admettre la clôture", () => {
    const actor = fetching();
    actor.send({ type: "PASSIVE_WAIT" });
    expect(actor.getSnapshot().context).toMatchObject({
      outcome: "NO_ACTION", marketAdmission: null, lastDecisionCandleClosedAt: 990,
      attempts: { marketData: 0 }, decisionId: null,
    });
    actor.send({ type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("scheduling");
  });

  it("restaure la protection, priorise la réduction sur doublon et passe par le risque", () => {
    const actor = fetching();
    const protection = {
      side: "LONG", averagePrice: 100, enteredAt: 500, extremePrice: 105,
      stopLossPrice: 95, takeProfitPrice: 110,
    } as const;
    send(actor, missing, { type: "RETRY_TIMER_ELAPSED" },
      { type: "PAPER_PROTECTION_UPDATED", protection }, reduction);
    expect(actor.getSnapshot().value).toBe("checkingRisk");
    expect(actor.getSnapshot().context).toMatchObject({
      paperProtection: protection, marketSnapshotId: "new-book", decisionId: "reduce-parent",
      indicatorsId: null, signalsId: null, attempts: { marketData: 0 },
      marketAdmission: { cycleId: "wake", candleClosedAt: 990, evaluatedAt: 1000 },
    });
    actor.send({ type: "RISK_REJECTED" });
    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context.outcome).toBe("RISK_REJECTED");
  });

  it("refuse une réduction périmée ou future sans réallocation", () => {
    const actor = fetching();
    actor.send({ ...reduction, evaluatedAt: 100_000 });
    expect(actor.getSnapshot().value).toBe("retryingMarketData");
    send(actor, { type: "RETRY_TIMER_ELAPSED" }, { ...reduction, candleClosedAt: 1001 });
    expect(actor.getSnapshot().value).toBe("persisting");
    expect(actor.getSnapshot().context).toMatchObject({
      decisionId: null, outcome: "NO_ACTION", marketAdmission: null, lastDecisionCandleClosedAt: 990,
    });
  });

  it("bloque après épuisement des reprises de la même bougie", () => {
    const actor = fetching();
    actor.send(missing);
    expect(actor.getSnapshot().value).toBe("retryingMarketData");
    send(actor, { type: "RETRY_TIMER_ELAPSED" }, missing, { type: "PERSIST_SUCCEEDED" });
    expect(actor.getSnapshot().value).toBe("failed");
    expect(actor.getSnapshot().context.lastError).toEqual(missing.error);
  });

  it.each(["INVALID_EXECUTION_CANDLE", "PERSISTENCE_FAILURE"] as const)(
    "bloque sans retry marché sur %s", (code) => {
      const actor = fetching();
      actor.send({ type: "MARKET_DATA_FAILED", error: error("market-data", code, true) });
      expect(actor.getSnapshot().value).toBe("persisting");
      expect(actor.getSnapshot().context.terminalFailure).toBe(true);
      actor.send({ type: "PERSIST_SUCCEEDED" });
      expect(actor.getSnapshot().value).toBe("failed");
    },
  );
});
