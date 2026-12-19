import { assign, setup } from "xstate";
import { normalizePaperPositionProtection } from "./paper-position-protection.js";

import type {
  RetryAttempts,
  RetryLimits,
  TradingCycleContext,
  TradingCycleEvent,
  TradingCycleInput,
  WorkflowError,
} from "./trading-cycle.types.js";

const defaultRetryLimits: RetryLimits = {
  schedule: 3,
  marketData: 3,
  authorization: 2,
  execution: 1,
  reconciliation: 4,
  persistence: 5,
};

const emptyAttempts = (): RetryAttempts => ({
  schedule: 0,
  marketData: 0,
  authorization: 0,
  execution: 0,
  reconciliation: 0,
  persistence: 0,
});

const eventError = (event: TradingCycleEvent): WorkflowError | null =>
  "error" in event ? event.error : null;

export const tradingCycleMachine = setup({
  types: {
    context: {} as TradingCycleContext,
    events: {} as TradingCycleEvent,
    input: {} as TradingCycleInput,
  },
  guards: {
    canStart: ({ event }) =>
      event.type === "START_REQUESTED" &&
      event.permissions.canControl &&
      event.permissions.canTrade,
    canControl: ({ event }) =>
      (event.type === "STOP_REQUESTED" ||
        event.type === "KILL_SWITCH_ENGAGED" ||
        event.type === "RESET") &&
      event.permissions.canControl &&
      (event.type !== "KILL_SWITCH_ENGAGED" ||
        event.controlId.trim().length > 0),
    isNewAlarm: ({ context, event }) =>
      event.type === "ALARM_FIRED" && event.cycleId !== context.cycleId,
    isDuplicateDecisionCandle: ({ context, event }) =>
      event.type === "MARKET_DATA_READY" &&
      context.lastDecisionCandleClosedAt !== null &&
      event.candleClosedAt <= context.lastDecisionCandleClosedAt,
    isFreshMarketData: ({ context, event }) =>
      (event.type === "MARKET_DATA_READY" || event.type === "PRIOR_STOP_REQUIRED") &&
      context.triggeredAt !== null &&
      Number.isSafeInteger(context.triggeredAt) &&
      context.triggeredAt >= 0 &&
      Number.isSafeInteger(event.candleClosedAt) &&
      event.candleClosedAt >= 0 &&
      Number.isSafeInteger(event.evaluatedAt) &&
      event.evaluatedAt >= context.triggeredAt &&
      event.candleClosedAt <= context.triggeredAt &&
      event.evaluatedAt - event.candleClosedAt <= context.maxMarketStalenessMs,
    hasAllocatedOrders: ({ event }) =>
      event.type === "ALLOCATION_COMPLETED" && event.orderCount > 0,
    hasTradePermission: ({ context }) => context.permissions.canTrade,
    authorizationIsUsable: ({ event }) =>
      event.type === "AUTHORIZATION_READY" &&
      event.expiresAt > event.issuedAt &&
      event.expiresAt - event.issuedAt <= 120_000,
    canRetryInvalidAuthorization: ({ context, event }) =>
      event.type === "AUTHORIZATION_READY" &&
      context.attempts.authorization < context.retryLimits.authorization,
    shouldRetrySchedule: ({ context, event }) =>
      event.type === "SCHEDULE_FAILED" &&
      event.error.retryable &&
      context.attempts.schedule < context.retryLimits.schedule,
    matchesLimitIntent: ({ context, event }) =>
      event.type === "LIMIT_ACCEPTED" && event.clientOrderId === context.clientOrderId,
    mustCancelPending: ({ context }) =>
      context.outcome === "ORDER_PENDING" && context.shutdownMode !== "none",
    settlementFailed: ({ event }) =>
      event.type === "MARKET_DATA_FAILED" &&
      (event.error.code === "INVALID_EXECUTION_CANDLE" ||
        event.error.code === "PERSISTENCE_FAILURE"),
    missingExecutionCandle: ({ event }) =>
      event.type === "MARKET_DATA_FAILED" && event.error.code === "MISSING_EXECUTION_CANDLE",
    shouldRetryMarketData: ({ context, event }) =>
      event.type === "MARKET_DATA_FAILED" &&
      event.error.retryable &&
      context.attempts.marketData < context.retryLimits.marketData,
    canRetryStaleMarketData: ({ context }) =>
      context.attempts.marketData < context.retryLimits.marketData,
    shouldRetryAuthorization: ({ context, event }) =>
      event.type === "AUTHORIZATION_FAILED" &&
      event.error.retryable &&
      context.attempts.authorization < context.retryLimits.authorization,
    shouldRetryExecution: ({ context, event }) =>
      event.type === "ORDER_REJECTED" &&
      event.error.retryable &&
      context.attempts.execution < context.retryLimits.execution,
    shouldRetryReconciliation: ({ context, event }) =>
      event.type === "RECONCILIATION_FAILED" &&
      event.error.retryable &&
      context.attempts.reconciliation < context.retryLimits.reconciliation,
    shouldRetryAccountReconciliation: ({ context, event }) =>
      event.type === "ACCOUNT_RECONCILIATION_FAILED" &&
      event.error.retryable &&
      context.attempts.reconciliation < context.retryLimits.reconciliation,
    shouldRetryPersistence: ({ context, event }) =>
      event.type === "PERSIST_FAILED" &&
      event.error.retryable &&
      context.attempts.persistence < context.retryLimits.persistence,
    shutdownRequested: ({ context }) => context.shutdownMode !== "none",
    shouldStopAfterPersistence: ({ context }) =>
      context.shutdownMode === "stop",
    shouldHaltAfterPersistence: ({ context }) =>
      (context.shutdownMode === "kill-switch" && context.killCompleted) ||
      context.shutdownMode === "permission-revoked",
    shouldExecuteKillAfterPersistence: ({ context }) =>
      context.shutdownMode === "kill-switch" && !context.killCompleted,
    shouldFailAfterPersistence: ({ context }) => context.terminalFailure,
  },
  actions: {
    recordPaperProtection: assign(({ event }) =>
      event.type === "PAPER_PROTECTION_UPDATED"
        ? { paperProtection: normalizePaperPositionProtection(event.protection) }
        : {}),
    initializeRun: assign(({ context, event }) => {
      if (event.type !== "START_REQUESTED") return {};
      return {
        permissions: event.permissions,
        marketAdmission: null,
        shutdownMode: "none" as const,
        killCompleted: false,
        outcome: "IDLE" as const,
        terminalFailure: false,
        lastError: null,
        attempts: { ...context.attempts, schedule: 0 },
      };
    }),
    recordStartDenied: assign(({ event }) => {
      if (event.type !== "START_REQUESTED") return {};
      return {
        lastError: {
          phase: "schedule" as const,
          code: event.permissions.canControl
            ? ("TRADE_PERMISSION_REQUIRED" as const)
            : ("CONTROL_PERMISSION_REQUIRED" as const),
          retryable: false,
        },
      };
    }),
    recordControlDenied: assign({
      lastError: {
        phase: "cancellation",
        code: "CONTROL_PERMISSION_REQUIRED",
        retryable: false,
      },
    }),
    recordSchedule: assign(({ context, event }) =>
      event.type === "SCHEDULE_SUCCEEDED"
        ? {
            nextWakeAt: event.nextWakeAt,
            attempts: { ...context.attempts, schedule: 0 },
          }
        : {},
    ),
    beginCycle: assign(({ event }) =>
      event.type === "ALARM_FIRED"
        ? {
            cycleId: event.cycleId,
            triggeredAt: event.triggeredAt,
            marketAdmission: null,
            nextWakeAt: null,
            marketSnapshotId: null,
            accountSnapshotId: null,
            indicatorsId: null,
            signalsId: null,
            decisionId: null,
            clientOrderId: null,
            exchangeOrderId: null,
            orderMayBeInFlight: false,
            authorizationExpiresAt: null,
            killCompleted: false,
            outcome: "RUNNING" as const,
            terminalFailure: false,
            lastError: null,
            attempts: emptyAttempts(),
          }
        : {},
    ),
    recordDuplicateAlarm: assign({
      lastError: () => ({
        phase: "schedule" as const,
        code: "DUPLICATE_ALARM" as const,
        retryable: false,
      }),
    }),
    recordMarketData: assign(({ context, event }) =>
      event.type === "MARKET_DATA_READY" || event.type === "PRIOR_STOP_REQUIRED"
        ? {
            marketSnapshotId: event.snapshotId,
            marketAdmission: {
              cycleId: context.cycleId ?? "",
              candleClosedAt: event.candleClosedAt,
              evaluatedAt: event.evaluatedAt,
            },
            lastDecisionCandleClosedAt: Math.max(
              context.lastDecisionCandleClosedAt ?? event.candleClosedAt,
              event.candleClosedAt,
            ),
            attempts: { ...context.attempts, marketData: 0 },
          }
        : {},
    ),
    recordAccountReconciliation: assign(({ context, event }) =>
      event.type === "ACCOUNT_RECONCILED"
        ? {
            accountSnapshotId: event.snapshotId,
            attempts: { ...context.attempts, reconciliation: 0 },
          }
        : {},
    ),
    recordDuplicateMarketData: assign(({ context, event }) =>
      event.type === "MARKET_DATA_READY"
        ? {
            marketSnapshotId: event.snapshotId,
            attempts: { ...context.attempts, marketData: 0 },
          }
        : {},
    ),
    recordStaleMarketData: assign(({ context }) => ({
      lastError: {
        phase: "market-data" as const,
        code: "STALE_MARKET_DATA" as const,
        retryable: true,
      },
      attempts: {
        ...context.attempts,
        marketData: context.attempts.marketData + 1,
      },
    })),
    recordIndicators: assign(({ event }) =>
      event.type === "INDICATORS_COMPUTED"
        ? { indicatorsId: event.indicatorsId }
        : {},
    ),
    recordSignals: assign(({ event }) =>
      event.type === "STRATEGIES_EVALUATED"
        ? { signalsId: event.signalsId }
        : {},
    ),
    recordDecision: assign(({ event }) =>
      event.type === "ALLOCATION_COMPLETED" || event.type === "PRIOR_STOP_REQUIRED"
        ? { decisionId: event.decisionId }
        : {},
    ),
    markNoAction: assign({ outcome: "NO_ACTION" }),
    markRiskRejected: assign({ outcome: "RISK_REJECTED" }),
    recordOrderIntent: assign(({ event }) =>
      event.type === "ORDER_INTENT_PERSISTED"
        ? { clientOrderId: event.clientOrderId }
        : {},
    ),
    recordAuthorization: assign(({ event }) =>
      event.type === "AUTHORIZATION_READY"
        ? { authorizationExpiresAt: event.expiresAt }
        : {},
    ),
    recordInvalidAuthorization: assign({
      authorizationExpiresAt: null,
      lastError: {
        phase: "authorization",
        code: "AUTHORIZATION_EXPIRED",
        retryable: true,
      },
    }),
    markOrderSubmissionStarted: assign({ orderMayBeInFlight: true }),
    recordLimitAccepted: assign({
      outcome: "ORDER_PENDING",
      orderMayBeInFlight: false,
      exchangeOrderId: null,
      authorizationExpiresAt: null,
    }),
    recordOrderConfirmed: assign(({ event }) =>
      event.type === "ORDER_CONFIRMED"
        ? {
            exchangeOrderId: event.exchangeOrderId,
            orderMayBeInFlight: false,
            outcome: "ORDER_CONFIRMED" as const,
          }
        : {},
    ),
    recordOrderRejected: assign({
      orderMayBeInFlight: false,
      outcome: "ORDER_REJECTED",
    }),
    recordOrderNoLongerNeeded: assign({
      orderMayBeInFlight: false,
      outcome: "NO_ACTION",
    }),
    recordProtectionFailure: assign(({ event }) =>
      event.type === "ORDER_PROTECTION_FAILED"
        ? {
            exchangeOrderId: event.exchangeOrderId,
            orderMayBeInFlight: false,
            outcome: "FAILED" as const,
            terminalFailure: true,
            lastError: event.error,
          }
        : {},
    ),
    recordReconciliation: assign(({ event }) =>
      event.type === "ORDER_RECONCILED"
        ? {
            exchangeOrderId: event.exchangeOrderId,
            orderMayBeInFlight: false,
            outcome:
              event.exchangeOrderId === null
                ? ("ORDER_REJECTED" as const)
                : ("ORDER_CONFIRMED" as const),
          }
        : {},
    ),
    requestStop: assign({ shutdownMode: "stop" }),
    requestKillSwitch: assign(({ event }) =>
      event.type === "KILL_SWITCH_ENGAGED"
        ? {
            shutdownMode: "kill-switch" as const,
            killRequestId: event.controlId,
            killCompleted: false,
          }
        : {},
    ),
    revokePermission: assign(({ context }) => ({
      permissions: { ...context.permissions, canTrade: false },
      shutdownMode: "permission-revoked" as const,
      lastError: {
        phase: "execution" as const,
        code: "PERMISSION_REVOKED" as const,
        retryable: false,
      },
    })),
    markCancelled: assign(({ context }) => ({
      outcome: "CANCELLED" as const,
      orderMayBeInFlight: false,
      killCompleted:
        context.shutdownMode === "kill-switch" || context.killCompleted,
    })),
    recordError: assign(({ event }) => ({ lastError: eventError(event) })),
    markFailed: assign({ outcome: "FAILED" }),
    markTerminalFailure: assign({
      outcome: "FAILED",
      terminalFailure: true,
      orderMayBeInFlight: false,
    }),
    incrementScheduleAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        schedule: context.attempts.schedule + 1,
      },
    })),
    incrementMarketDataAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        marketData: context.attempts.marketData + 1,
      },
    })),
    incrementAuthorizationAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        authorization: context.attempts.authorization + 1,
      },
    })),
    incrementExecutionAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        execution: context.attempts.execution + 1,
      },
      orderMayBeInFlight: false,
    })),
    incrementReconciliationAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        reconciliation: context.attempts.reconciliation + 1,
      },
    })),
    incrementPersistenceAttempt: assign(({ context }) => ({
      attempts: {
        ...context.attempts,
        persistence: context.attempts.persistence + 1,
      },
    })),
    clearTransientAuthorization: assign({ authorizationExpiresAt: null }),
    resetMachine: assign(({ context }) => ({
      paperProtection: null,
      permissions: { canControl: false, canTrade: false },
      cycleId: null,
      triggeredAt: null,
      nextWakeAt: null,
      marketSnapshotId: null,
      marketAdmission: null,
      accountSnapshotId: null,
      indicatorsId: null,
      signalsId: null,
      decisionId: null,
      clientOrderId: null,
      exchangeOrderId: null,
      orderMayBeInFlight: false,
      authorizationExpiresAt: null,
      shutdownMode: "none" as const,
      killRequestId: null,
      killCompleted: false,
      outcome: "IDLE" as const,
      terminalFailure: false,
      lastError: null,
      attempts: emptyAttempts(),
      retryLimits: context.retryLimits,
    })),
  },
}).createMachine({
  id: "tradingCycle",
  context: ({ input }) => ({
    paperProtection: null,
    agentId: input.agentId,
    strategyIds: input.strategyIds,
    permissions: { canControl: false, canTrade: false },
    cycleId: null,
    triggeredAt: null,
    nextWakeAt: null,
    marketSnapshotId: null,
    marketAdmission: null,
    accountSnapshotId: null,
    lastDecisionCandleClosedAt: input.lastDecisionCandleClosedAt ?? null,
    indicatorsId: null,
    signalsId: null,
    decisionId: null,
    clientOrderId: null,
    exchangeOrderId: null,
    orderMayBeInFlight: false,
    authorizationExpiresAt: null,
    shutdownMode: "none",
    killRequestId: null,
    killCompleted: false,
    outcome: "IDLE",
    terminalFailure: false,
    lastError: null,
    maxMarketStalenessMs: input.maxMarketStalenessMs ?? 90_000,
    retryLimits: { ...defaultRetryLimits, ...input.retryLimits },
    attempts: emptyAttempts(),
  }),
  initial: "stopped",
  on: {
    STOP_REQUESTED: [
      { guard: "canControl", actions: "requestStop" },
      { actions: "recordControlDenied" },
    ],
    KILL_SWITCH_ENGAGED: [
      { guard: "canControl", actions: "requestKillSwitch" },
      { actions: "recordControlDenied" },
    ],
    PERMISSION_REVOKED: { actions: "revokePermission" },
  },
  states: {
    stopped: {
      on: {
        START_REQUESTED: [
          {
            guard: "canStart",
            target: "scheduling",
            actions: "initializeRun",
          },
          { actions: "recordStartDenied" },
        ],
        KILL_SWITCH_ENGAGED: [
          {
            guard: "canControl",
            target: "cancelling",
            actions: "requestKillSwitch",
          },
          { actions: "recordControlDenied" },
        ],
      },
    },
    scheduling: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        SCHEDULE_SUCCEEDED: {
          target: "waiting",
          actions: "recordSchedule",
        },
        SCHEDULE_FAILED: [
          {
            guard: "shouldRetrySchedule",
            target: "retryingSchedule",
            actions: ["recordError", "incrementScheduleAttempt"],
          },
          { target: "failed", actions: ["recordError", "markFailed"] },
        ],
      },
    },
    retryingSchedule: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        RETRY_TIMER_ELAPSED: "scheduling",
      },
    },
    waiting: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        ALARM_FIRED: [
          {
            guard: "isNewAlarm",
            target: "reconcilingAccount",
            actions: "beginCycle",
          },
          { actions: "recordDuplicateAlarm" },
        ],
      },
    },
    reconcilingAccount: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        ACCOUNT_RECONCILED: {
          target: "fetchingMarketData",
          actions: "recordAccountReconciliation",
        },
        ACCOUNT_RECONCILIATION_FAILED: [
          {
            guard: "shouldRetryAccountReconciliation",
            target: "retryingAccountReconciliation",
            actions: ["recordError", "incrementReconciliationAttempt"],
          },
          {
            target: "persisting",
            actions: ["recordError", "markFailed"],
          },
        ],
      },
    },
    retryingAccountReconciliation: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: { RETRY_TIMER_ELAPSED: "reconcilingAccount" },
    },
    fetchingMarketData: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        PAPER_PROTECTION_UPDATED: { actions: "recordPaperProtection" },
        PASSIVE_WAIT: { target: "persisting", actions: "markNoAction" },
        // Une réduction durable précède la déduplication des décisions ordinaires.
        PRIOR_STOP_REQUIRED: [
          {
            guard: "isFreshMarketData",
            target: "checkingRisk",
            actions: ["recordMarketData", "recordDecision"],
          },
          {
            guard: "canRetryStaleMarketData",
            target: "retryingMarketData",
            actions: "recordStaleMarketData",
          },
          {
            target: "persisting",
            actions: ["recordStaleMarketData", "markNoAction"],
          },
        ],
        MARKET_DATA_READY: [
          {
            guard: "isDuplicateDecisionCandle",
            target: "persisting",
            actions: ["recordDuplicateMarketData", "markNoAction"],
          },
          {
            guard: "isFreshMarketData",
            target: "computingIndicators",
            actions: "recordMarketData",
          },
          {
            guard: "canRetryStaleMarketData",
            target: "retryingMarketData",
            actions: "recordStaleMarketData",
          },
          {
            target: "persisting",
            actions: ["recordStaleMarketData", "markNoAction"],
          },
        ],
        MARKET_DATA_FAILED: [
          {
            guard: "settlementFailed",
            target: "persisting",
            actions: ["recordError", "markTerminalFailure"],
          },
          {
            guard: "shouldRetryMarketData",
            target: "retryingMarketData",
            actions: ["recordError", "incrementMarketDataAttempt"],
          },
          {
            guard: "missingExecutionCandle",
            target: "persisting",
            actions: ["recordError", "markTerminalFailure"],
          },
          {
            target: "persisting",
            actions: ["recordError", "markFailed"],
          },
        ],
      },
    },
    retryingMarketData: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        RETRY_TIMER_ELAPSED: "fetchingMarketData",
      },
    },
    computingIndicators: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        INDICATORS_COMPUTED: {
          target: "evaluatingStrategies",
          actions: "recordIndicators",
        },
        INDICATORS_FAILED: {
          target: "persisting",
          actions: ["recordError", "markFailed"],
        },
      },
    },
    evaluatingStrategies: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        STRATEGIES_EVALUATED: {
          target: "allocating",
          actions: "recordSignals",
        },
        STRATEGIES_FAILED: {
          target: "persisting",
          actions: ["recordError", "markFailed"],
        },
      },
    },
    allocating: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        PAPER_PROTECTION_UPDATED: { actions: "recordPaperProtection" },
        ALLOCATION_COMPLETED: [
          {
            guard: "hasAllocatedOrders",
            target: "checkingRisk",
            actions: "recordDecision",
          },
          {
            target: "persisting",
            actions: ["recordDecision", "markNoAction"],
          },
        ],
        ALLOCATION_FAILED: {
          target: "persisting",
          actions: ["recordError", "markFailed"],
        },
      },
    },
    checkingRisk: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        RISK_APPROVED: [
          { guard: "hasTradePermission", target: "persistingOrderIntent" },
          { target: "cancelling", actions: "revokePermission" },
        ],
        RISK_REJECTED: {
          target: "persisting",
          actions: "markRiskRejected",
        },
        RISK_FAILED: {
          target: "persisting",
          actions: ["recordError", "markFailed"],
        },
      },
    },
    persistingOrderIntent: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        ORDER_INTENT_PERSISTED: {
          target: "authorizing",
          actions: "recordOrderIntent",
        },
        ORDER_INTENT_FAILED: {
          target: "persisting",
          actions: ["recordError", "markFailed"],
        },
      },
    },
    authorizing: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        AUTHORIZATION_READY: [
          {
            guard: "authorizationIsUsable",
            target: "submittingOrder",
            actions: ["recordAuthorization", "markOrderSubmissionStarted"],
          },
          {
            guard: "canRetryInvalidAuthorization",
            target: "retryingAuthorization",
            actions: [
              "recordInvalidAuthorization",
              "incrementAuthorizationAttempt",
            ],
          },
          {
            target: "persisting",
            actions: ["recordInvalidAuthorization", "markFailed"],
          },
        ],
        AUTHORIZATION_FAILED: [
          {
            guard: "shouldRetryAuthorization",
            target: "retryingAuthorization",
            actions: ["recordError", "incrementAuthorizationAttempt"],
          },
          {
            target: "persisting",
            actions: ["recordError", "markFailed"],
          },
        ],
      },
    },
    retryingAuthorization: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        RETRY_TIMER_ELAPSED: "authorizing",
      },
    },
    submittingOrder: {
      always: {
        guard: "shutdownRequested",
        target: "reconcilingOrder",
      },
      on: {
        PAPER_PROTECTION_UPDATED: { actions: "recordPaperProtection" },
        LIMIT_ACCEPTED: {
          guard: "matchesLimitIntent",
          target: "persisting",
          actions: "recordLimitAccepted",
        },
        ORDER_CONFIRMED: {
          target: "persisting",
          actions: "recordOrderConfirmed",
        },
        ORDER_REJECTED: [
          {
            guard: "shouldRetryExecution",
            target: "retryingExecution",
            actions: [
              "recordError",
              "incrementExecutionAttempt",
              "clearTransientAuthorization",
            ],
          },
          {
            target: "persisting",
            actions: ["recordError", "recordOrderRejected"],
          },
        ],
        ORDER_NO_LONGER_NEEDED: {
          target: "persisting",
          actions: "recordOrderNoLongerNeeded",
        },
        ORDER_OUTCOME_UNKNOWN: {
          target: "reconcilingOrder",
          actions: "recordError",
        },
        ORDER_PROTECTION_FAILED: {
          target: "persisting",
          actions: "recordProtectionFailure",
        },
      },
    },
    retryingExecution: {
      always: {
        guard: "shutdownRequested",
        target: "cancelling",
      },
      on: {
        RETRY_TIMER_ELAPSED: "authorizing",
      },
    },
    reconcilingOrder: {
      on: {
        PAPER_PROTECTION_UPDATED: { actions: "recordPaperProtection" },
        LIMIT_ACCEPTED: {
          guard: "matchesLimitIntent",
          target: "persisting",
          actions: "recordLimitAccepted",
        },
        ORDER_RECONCILED: {
          target: "persisting",
          actions: "recordReconciliation",
        },
        RECONCILIATION_FAILED: [
          {
            guard: "shouldRetryReconciliation",
            target: "retryingReconciliation",
            actions: ["recordError", "incrementReconciliationAttempt"],
          },
          { target: "failed", actions: ["recordError", "markFailed"] },
        ],
        ORDER_PROTECTION_FAILED: {
          target: "persisting",
          actions: "recordProtectionFailure",
        },
        ORDER_NO_LONGER_NEEDED: {
          target: "persisting",
          actions: "recordOrderNoLongerNeeded",
        },
      },
    },
    retryingReconciliation: {
      on: {
        RETRY_TIMER_ELAPSED: "reconcilingOrder",
      },
    },
    cancelling: {
      on: {
        EFFECT_CANCELLED: {
          target: "persisting",
          actions: "markCancelled",
        },
        EFFECT_CANCEL_FAILED: {
          target: "persisting",
          actions: ["recordError", "markTerminalFailure"],
        },
      },
    },
    persisting: {
      on: {
        PERSIST_SUCCEEDED: [
          { guard: "shouldFailAfterPersistence", target: "failed" },
          { guard: "mustCancelPending", target: "cancelling" },
          { guard: "shouldStopAfterPersistence", target: "stopped" },
          {
            guard: "shouldExecuteKillAfterPersistence",
            target: "cancelling",
          },
          { guard: "shouldHaltAfterPersistence", target: "halted" },
          { target: "scheduling" },
        ],
        PERSIST_FAILED: [
          {
            guard: "shouldRetryPersistence",
            target: "retryingPersistence",
            actions: ["recordError", "incrementPersistenceAttempt"],
          },
          { target: "failed", actions: ["recordError", "markFailed"] },
        ],
      },
    },
    retryingPersistence: {
      on: {
        RETRY_TIMER_ELAPSED: "persisting",
      },
    },
    failed: {
      on: {
        RESET: [
          {
            guard: "canControl",
            target: "stopped",
            actions: "resetMachine",
          },
          { actions: "recordControlDenied" },
        ],
      },
    },
    halted: {
      on: {
        RESET: [
          {
            guard: "canControl",
            target: "stopped",
            actions: "resetMachine",
          },
          { actions: "recordControlDenied" },
        ],
      },
    },
  },
});
