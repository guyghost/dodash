import type { PaperPositionProtection } from "./paper-position-protection.js";

export type ShutdownMode =
  | "none"
  | "stop"
  | "kill-switch"
  | "permission-revoked";

export type CycleOutcome =
  | "IDLE"
  | "RUNNING"
  | "NO_ACTION"
  | "RISK_REJECTED"
  | "ORDER_PENDING"
  | "ORDER_EXPIRED"
  | "ORDER_CONFIRMED"
  | "ORDER_REJECTED"
  | "CANCELLED"
  | "FAILED";

export type WorkflowPhase =
  | "schedule"
  | "market-data"
  | "indicators"
  | "strategies"
  | "allocation"
  | "risk"
  | "order-intent"
  | "authorization"
  | "execution"
  | "reconciliation"
  | "persistence"
  | "cancellation";

export type WorkflowErrorCode =
  | "CONTROL_PERMISSION_REQUIRED"
  | "TRADE_PERMISSION_REQUIRED"
  | "PERMISSION_REVOKED"
  | "DUPLICATE_ALARM"
  | "STALE_MARKET_DATA"
  | "MISSING_EXECUTION_CANDLE"
  | "INVALID_EXECUTION_CANDLE"
  | "RATE_LIMITED"
  | "MARKET_SOURCES_EXHAUSTED"
  | "NETWORK_UNAVAILABLE"
  | "INVALID_RESPONSE"
  | "INVALID_INDICATORS"
  | "STRATEGY_FAILURE"
  | "ALLOCATION_FAILURE"
  | "RISK_FAILURE"
  | "ORDER_INTENT_FAILURE"
  | "AUTHENTICATION_FAILURE"
  | "AUTHORIZATION_EXPIRED"
  | "ORDER_REJECTED"
  | "ORDER_OUTCOME_UNKNOWN"
  | "RECONCILIATION_FAILURE"
  | "PERSISTENCE_FAILURE"
  | "SCHEDULE_FAILURE"
  | "CANCELLATION_FAILURE";

export interface WorkflowError {
  readonly phase: WorkflowPhase;
  readonly code: WorkflowErrorCode;
  readonly retryable: boolean;
  /**
   * Code fin optionnel du refus quand `code` vaut `ORDER_REJECTED` :
   * vocabulaire fermé de l'adaptateur d'exécution paper
   * (`packages/paper-execution`) — `INSUFFICIENT_CASH`,
   * `INSUFFICIENT_POSITION`, `INVALID_BROKER_CONFIG`,
   * `INVALID_MARKET_PRICE`, `INVALID_FILL_RESULT`. Absent pour tout
   * autre code ou adaptateur sans code fin (dao #47 — projection
   * télémétrie blob7). Champ de diagnostic uniquement : il ne pilote
   * aucune garde, transition ou décision.
   */
  readonly detail?: string;
  /**
   * Délai `Retry-After` amont en millisecondes (amendement effects.md
   * 2026-09-28). Champ de diagnostic consommé par le planificateur pur
   * `planMarketRetry` ; aucune garde ni transition ne le lit.
   */
  readonly retryAfterMs?: number;
}

export interface ControlPermissions {
  readonly canControl: boolean;
  readonly canTrade: boolean;
}

export interface RetryLimits {
  readonly schedule: number;
  readonly marketData: number;
  readonly authorization: number;
  readonly execution: number;
  readonly reconciliation: number;
  readonly persistence: number;
}

export interface RetryAttempts {
  readonly schedule: number;
  readonly marketData: number;
  readonly authorization: number;
  readonly execution: number;
  readonly reconciliation: number;
  readonly persistence: number;
}

export interface TradingCycleInput {
  readonly agentId: string;
  readonly strategyIds: readonly string[];
  readonly maxMarketStalenessMs?: number;
  readonly lastDecisionCandleClosedAt?: number | null;
  readonly retryLimits?: Partial<RetryLimits>;
}

export interface MarketAdmission {
  readonly cycleId: string;
  readonly candleClosedAt: number;
  readonly evaluatedAt: number;
}

export interface TradingCycleContext {
  readonly paperProtection?: PaperPositionProtection | null;
  readonly agentId: string;
  readonly strategyIds: readonly string[];
  readonly permissions: ControlPermissions;
  readonly cycleId: string | null;
  readonly triggeredAt: number | null;
  readonly nextWakeAt: number | null;
  readonly marketSnapshotId: string | null;
  readonly accountSnapshotId: string | null;
  readonly lastDecisionCandleClosedAt: number | null;
  readonly marketAdmission: MarketAdmission | null;
  readonly indicatorsId: string | null;
  readonly signalsId: string | null;
  readonly decisionId: string | null;
  readonly clientOrderId: string | null;
  readonly exchangeOrderId: string | null;
  readonly orderMayBeInFlight: boolean;
  readonly authorizationExpiresAt: number | null;
  readonly shutdownMode: ShutdownMode;
  readonly killRequestId: string | null;
  readonly killCompleted: boolean;
  readonly outcome: CycleOutcome;
  readonly terminalFailure: boolean;
  readonly lastError: WorkflowError | null;
  readonly maxMarketStalenessMs: number;
  readonly retryLimits: RetryLimits;
  readonly attempts: RetryAttempts;
}

export type TradingCycleEvent =
  | { readonly type: "LIMIT_ACCEPTED"; readonly clientOrderId: string }
  | { readonly type: "PASSIVE_WAIT" }
  | {
      readonly type: "PRIOR_STOP_REQUIRED";
      readonly decisionId: string;
      readonly snapshotId: string;
      readonly candleClosedAt: number;
      readonly evaluatedAt: number;
    }
  | { readonly type: "PAPER_PROTECTION_UPDATED"; readonly protection: PaperPositionProtection | null }
  | {
      readonly type: "START_REQUESTED";
      readonly permissions: ControlPermissions;
    }
  | {
      readonly type: "STOP_REQUESTED";
      readonly permissions: ControlPermissions;
    }
  | {
      readonly type: "KILL_SWITCH_ENGAGED";
      readonly permissions: ControlPermissions;
      readonly controlId: string;
    }
  | { readonly type: "PERMISSION_REVOKED" }
  | { readonly type: "RESET"; readonly permissions: ControlPermissions }
  | { readonly type: "SCHEDULE_SUCCEEDED"; readonly nextWakeAt: number }
  | { readonly type: "SCHEDULE_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "ALARM_FIRED";
      readonly cycleId: string;
      readonly triggeredAt: number;
    }
  | {
      readonly type: "MARKET_DATA_READY";
      readonly snapshotId: string;
      readonly candleClosedAt: number;
      /** Horloge du shell après fetch et checkpoint, avant admission du snapshot. */
      readonly evaluatedAt: number;
    }
  | {
      readonly type: "ACCOUNT_RECONCILED";
      readonly snapshotId: string;
    }
  | {
      readonly type: "ACCOUNT_RECONCILIATION_FAILED";
      readonly error: WorkflowError;
    }
  | { readonly type: "MARKET_DATA_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "INDICATORS_COMPUTED";
      readonly indicatorsId: string;
    }
  | { readonly type: "INDICATORS_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "STRATEGIES_EVALUATED";
      readonly signalsId: string;
    }
  | { readonly type: "STRATEGIES_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "ALLOCATION_COMPLETED";
      readonly decisionId: string;
      readonly orderCount: number;
    }
  | { readonly type: "ALLOCATION_FAILED"; readonly error: WorkflowError }
  | { readonly type: "RISK_APPROVED" }
  | { readonly type: "RISK_REJECTED" }
  | { readonly type: "RISK_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "ORDER_INTENT_PERSISTED";
      readonly clientOrderId: string;
    }
  | { readonly type: "ORDER_INTENT_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "AUTHORIZATION_READY";
      readonly expiresAt: number;
      readonly issuedAt: number;
    }
  | { readonly type: "AUTHORIZATION_FAILED"; readonly error: WorkflowError }
  | {
      readonly type: "ORDER_CONFIRMED";
      readonly exchangeOrderId: string;
    }
  | { readonly type: "ORDER_REJECTED"; readonly error: WorkflowError }
  | { readonly type: "ORDER_NO_LONGER_NEEDED" }
  | { readonly type: "ORDER_OUTCOME_UNKNOWN"; readonly error: WorkflowError }
  | {
      readonly type: "ORDER_PROTECTION_FAILED";
      readonly exchangeOrderId: string | null;
      readonly error: WorkflowError;
    }
  | {
      readonly type: "ORDER_RECONCILED";
      readonly exchangeOrderId: string | null;
    }
  | { readonly type: "RECONCILIATION_FAILED"; readonly error: WorkflowError }
  | { readonly type: "PERSIST_SUCCEEDED" }
  | { readonly type: "PERSIST_FAILED"; readonly error: WorkflowError }
  | { readonly type: "EFFECT_CANCELLED" }
  | { readonly type: "EFFECT_CANCEL_FAILED"; readonly error: WorkflowError }
  | { readonly type: "RETRY_TIMER_ELAPSED" };
