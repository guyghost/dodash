/-
  Main.lean — Exécutable `dodash-oracle`
  Évalue directement les fonctions Lean prouvées (`DodashFormal.TradingCycle` et
  `DodashFormal.Risk`) sur un corpus déterministe de traces et de cas limites,
  et émet un JSON canonique consommé par Vitest.
-/
import DodashFormal

open DodashFormal.TradingCycle
open DodashFormal.Risk

namespace OracleJson

def escapeJsonString (s : String) : String :=
  let rec loop : List Char → String → String
    | [], acc => acc
    | '"' :: cs, acc => loop cs (acc ++ "\\\"")
    | '\\' :: cs, acc => loop cs (acc ++ "\\\\")
    | '\n' :: cs, acc => loop cs (acc ++ "\\n")
    | c :: cs, acc => loop cs (acc.push c)
  loop s.toList ""

def jStr (s : String) : String := "\"" ++ escapeJsonString s ++ "\""
def jBool (b : Bool) : String := if b then "true" else "false"
def jInt (n : Int) : String := toString n
def jNat (n : Nat) : String := toString n

def jOptStr : Option String → String
  | none => "null"
  | some s => jStr s

def jOptInt : Option Int → String
  | none => "null"
  | some n => jInt n

def jObj (fields : List (String × String)) : String :=
  "{" ++ String.intercalate "," (fields.map fun (k, v) => jStr k ++ ":" ++ v) ++ "}"

def jArr (items : List String) : String :=
  "[" ++ String.intercalate "," items ++ "]"

/-! ## Sérialisation `TradingCycle` -/

def stateToStr : State → String
  | .stopped => "stopped"
  | .scheduling => "scheduling"
  | .retryingSchedule => "retryingSchedule"
  | .waiting => "waiting"
  | .reconcilingAccount => "reconcilingAccount"
  | .retryingAccountReconciliation => "retryingAccountReconciliation"
  | .fetchingMarketData => "fetchingMarketData"
  | .retryingMarketData => "retryingMarketData"
  | .computingIndicators => "computingIndicators"
  | .evaluatingStrategies => "evaluatingStrategies"
  | .allocating => "allocating"
  | .checkingRisk => "checkingRisk"
  | .persistingOrderIntent => "persistingOrderIntent"
  | .authorizing => "authorizing"
  | .retryingAuthorization => "retryingAuthorization"
  | .submittingOrder => "submittingOrder"
  | .retryingExecution => "retryingExecution"
  | .reconcilingOrder => "reconcilingOrder"
  | .retryingReconciliation => "retryingReconciliation"
  | .cancelling => "cancelling"
  | .persisting => "persisting"
  | .retryingPersistence => "retryingPersistence"
  | .failed => "failed"
  | .halted => "halted"

def shutdownModeToStr : ShutdownMode → String
  | .none => "none"
  | .stop => "stop"
  | .killSwitch => "kill-switch"
  | .permissionRevoked => "permission-revoked"

def outcomeToStr : CycleOutcome → String
  | .IDLE => "IDLE"
  | .RUNNING => "RUNNING"
  | .NO_ACTION => "NO_ACTION"
  | .RISK_REJECTED => "RISK_REJECTED"
  | .ORDER_PENDING => "ORDER_PENDING"
  | .ORDER_EXPIRED => "ORDER_EXPIRED"
  | .ORDER_CONFIRMED => "ORDER_CONFIRMED"
  | .ORDER_REJECTED => "ORDER_REJECTED"
  | .CANCELLED => "CANCELLED"
  | .FAILED => "FAILED"

def phaseToStr : WorkflowPhase → String
  | .schedule => "schedule"
  | .marketData => "market-data"
  | .indicators => "indicators"
  | .strategies => "strategies"
  | .allocation => "allocation"
  | .risk => "risk"
  | .orderIntent => "order-intent"
  | .authorization => "authorization"
  | .execution => "execution"
  | .reconciliation => "reconciliation"
  | .persistence => "persistence"
  | .cancellation => "cancellation"

def errorCodeToStr : WorkflowErrorCode → String
  | .CONTROL_PERMISSION_REQUIRED => "CONTROL_PERMISSION_REQUIRED"
  | .TRADE_PERMISSION_REQUIRED => "TRADE_PERMISSION_REQUIRED"
  | .PERMISSION_REVOKED => "PERMISSION_REVOKED"
  | .DUPLICATE_ALARM => "DUPLICATE_ALARM"
  | .MISSING_EXECUTION_CANDLE => "MISSING_EXECUTION_CANDLE"
  | .INVALID_EXECUTION_CANDLE => "INVALID_EXECUTION_CANDLE"
  | .STALE_MARKET_DATA => "STALE_MARKET_DATA"
  | .RATE_LIMITED => "RATE_LIMITED"
  | .MARKET_SOURCES_EXHAUSTED => "MARKET_SOURCES_EXHAUSTED"
  | .NETWORK_UNAVAILABLE => "NETWORK_UNAVAILABLE"
  | .INVALID_RESPONSE => "INVALID_RESPONSE"
  | .INVALID_INDICATORS => "INVALID_INDICATORS"
  | .STRATEGY_FAILURE => "STRATEGY_FAILURE"
  | .ALLOCATION_FAILURE => "ALLOCATION_FAILURE"
  | .RISK_FAILURE => "RISK_FAILURE"
  | .ORDER_INTENT_FAILURE => "ORDER_INTENT_FAILURE"
  | .AUTHENTICATION_FAILURE => "AUTHENTICATION_FAILURE"
  | .AUTHORIZATION_EXPIRED => "AUTHORIZATION_EXPIRED"
  | .ORDER_REJECTED => "ORDER_REJECTED"
  | .ORDER_OUTCOME_UNKNOWN => "ORDER_OUTCOME_UNKNOWN"
  | .RECONCILIATION_FAILURE => "RECONCILIATION_FAILURE"
  | .PERSISTENCE_FAILURE => "PERSISTENCE_FAILURE"
  | .SCHEDULE_FAILURE => "SCHEDULE_FAILURE"
  | .CANCELLATION_FAILURE => "CANCELLATION_FAILURE"

def permissionsJson (p : ControlPermissions) : String :=
  jObj [("canControl", jBool p.canControl), ("canTrade", jBool p.canTrade)]

def errorJson (e : WorkflowError) : String :=
  jObj [
    ("phase", jStr (phaseToStr e.phase)),
    ("code", jStr (errorCodeToStr e.code)),
    ("retryable", jBool e.retryable)
  ]

def optErrorJson : Option WorkflowError → String
  | none => "null"
  | some e => errorJson e

def admissionJson : Option MarketAdmission → String
  | none => "null"
  | some a =>
    jObj [
      ("cycleId", jStr a.cycleId),
      ("candleClosedAt", jInt a.candleClosedAt),
      ("evaluatedAt", jInt a.evaluatedAt)
    ]

def retryLimitsJson (r : RetryLimits) : String :=
  jObj [
    ("schedule", jNat r.schedule),
    ("marketData", jNat r.marketData),
    ("authorization", jNat r.authorization),
    ("execution", jNat r.execution),
    ("reconciliation", jNat r.reconciliation),
    ("persistence", jNat r.persistence)
  ]

def attemptsJson (a : RetryAttempts) : String :=
  jObj [
    ("schedule", jNat a.schedule),
    ("marketData", jNat a.marketData),
    ("authorization", jNat a.authorization),
    ("execution", jNat a.execution),
    ("reconciliation", jNat a.reconciliation),
    ("persistence", jNat a.persistence)
  ]

def inputJson (i : MachineInput) : String :=
  jObj [
    ("agentId", jStr i.agentId),
    ("maxMarketStalenessMs", jInt i.maxMarketStalenessMs),
    ("lastDecisionCandleClosedAt", jOptInt i.lastDecisionCandleClosedAt),
    ("retryLimits", retryLimitsJson i.retryLimits)
  ]

def eventJson : Event → String
  | .PAPER_PROTECTION_UPDATED =>
    jObj [("type", jStr "PAPER_PROTECTION_UPDATED"), ("protection", "null")]
  | .START_REQUESTED p =>
    jObj [("type", jStr "START_REQUESTED"), ("permissions", permissionsJson p)]
  | .STOP_REQUESTED p =>
    jObj [("type", jStr "STOP_REQUESTED"), ("permissions", permissionsJson p)]
  | .KILL_SWITCH_ENGAGED p cid =>
    jObj [("type", jStr "KILL_SWITCH_ENGAGED"), ("permissions", permissionsJson p), ("controlId", jStr cid)]
  | .PERMISSION_REVOKED =>
    jObj [("type", jStr "PERMISSION_REVOKED")]
  | .RESET p =>
    jObj [("type", jStr "RESET"), ("permissions", permissionsJson p)]
  | .SCHEDULE_SUCCEEDED wake =>
    jObj [("type", jStr "SCHEDULE_SUCCEEDED"), ("nextWakeAt", jInt wake)]
  | .SCHEDULE_FAILED err =>
    jObj [("type", jStr "SCHEDULE_FAILED"), ("error", errorJson err)]
  | .ALARM_FIRED cid trig =>
    jObj [("type", jStr "ALARM_FIRED"), ("cycleId", jStr cid), ("triggeredAt", jInt trig)]
  | .ACCOUNT_RECONCILED sid =>
    jObj [("type", jStr "ACCOUNT_RECONCILED"), ("snapshotId", jStr sid)]
  | .ACCOUNT_RECONCILIATION_FAILED err =>
    jObj [("type", jStr "ACCOUNT_RECONCILIATION_FAILED"), ("error", errorJson err)]
  | .PASSIVE_WAIT => jObj [("type", jStr "PASSIVE_WAIT")]
  | .LIMIT_ACCEPTED cid =>
    jObj [("type", jStr "LIMIT_ACCEPTED"), ("clientOrderId", jStr cid)]
  | .PRIOR_STOP_REQUIRED did sid candle evalAt =>
    jObj [
      ("type", jStr "PRIOR_STOP_REQUIRED"), ("decisionId", jStr did),
      ("snapshotId", jStr sid), ("candleClosedAt", jInt candle), ("evaluatedAt", jInt evalAt)
    ]
  | .MARKET_DATA_READY sid candle evalAt =>
    jObj [
      ("type", jStr "MARKET_DATA_READY"),
      ("snapshotId", jStr sid),
      ("candleClosedAt", jInt candle),
      ("evaluatedAt", jInt evalAt)
    ]
  | .MARKET_DATA_FAILED err =>
    jObj [("type", jStr "MARKET_DATA_FAILED"), ("error", errorJson err)]
  | .INDICATORS_COMPUTED iid =>
    jObj [("type", jStr "INDICATORS_COMPUTED"), ("indicatorsId", jStr iid)]
  | .INDICATORS_FAILED err =>
    jObj [("type", jStr "INDICATORS_FAILED"), ("error", errorJson err)]
  | .STRATEGIES_EVALUATED sid =>
    jObj [("type", jStr "STRATEGIES_EVALUATED"), ("signalsId", jStr sid)]
  | .STRATEGIES_FAILED err =>
    jObj [("type", jStr "STRATEGIES_FAILED"), ("error", errorJson err)]
  | .ALLOCATION_COMPLETED did cnt =>
    jObj [("type", jStr "ALLOCATION_COMPLETED"), ("decisionId", jStr did), ("orderCount", jNat cnt)]
  | .ALLOCATION_FAILED err =>
    jObj [("type", jStr "ALLOCATION_FAILED"), ("error", errorJson err)]
  | .RISK_APPROVED =>
    jObj [("type", jStr "RISK_APPROVED")]
  | .RISK_REJECTED =>
    jObj [("type", jStr "RISK_REJECTED")]
  | .RISK_FAILED err =>
    jObj [("type", jStr "RISK_FAILED"), ("error", errorJson err)]
  | .ORDER_INTENT_PERSISTED cid =>
    jObj [("type", jStr "ORDER_INTENT_PERSISTED"), ("clientOrderId", jStr cid)]
  | .ORDER_INTENT_FAILED err =>
    jObj [("type", jStr "ORDER_INTENT_FAILED"), ("error", errorJson err)]
  | .AUTHORIZATION_READY exp iss =>
    jObj [("type", jStr "AUTHORIZATION_READY"), ("expiresAt", jInt exp), ("issuedAt", jInt iss)]
  | .AUTHORIZATION_FAILED err =>
    jObj [("type", jStr "AUTHORIZATION_FAILED"), ("error", errorJson err)]
  | .ORDER_CONFIRMED eid =>
    jObj [("type", jStr "ORDER_CONFIRMED"), ("exchangeOrderId", jStr eid)]
  | .ORDER_REJECTED err =>
    jObj [("type", jStr "ORDER_REJECTED"), ("error", errorJson err)]
  | .ORDER_NO_LONGER_NEEDED =>
    jObj [("type", jStr "ORDER_NO_LONGER_NEEDED")]
  | .ORDER_OUTCOME_UNKNOWN err =>
    jObj [("type", jStr "ORDER_OUTCOME_UNKNOWN"), ("error", errorJson err)]
  | .ORDER_PROTECTION_FAILED eid err =>
    jObj [("type", jStr "ORDER_PROTECTION_FAILED"), ("exchangeOrderId", jOptStr eid), ("error", errorJson err)]
  | .ORDER_RECONCILED eid =>
    jObj [("type", jStr "ORDER_RECONCILED"), ("exchangeOrderId", jOptStr eid)]
  | .RECONCILIATION_FAILED err =>
    jObj [("type", jStr "RECONCILIATION_FAILED"), ("error", errorJson err)]
  | .PERSIST_SUCCEEDED =>
    jObj [("type", jStr "PERSIST_SUCCEEDED")]
  | .PERSIST_FAILED err =>
    jObj [("type", jStr "PERSIST_FAILED"), ("error", errorJson err)]
  | .EFFECT_CANCELLED =>
    jObj [("type", jStr "EFFECT_CANCELLED")]
  | .EFFECT_CANCEL_FAILED err =>
    jObj [("type", jStr "EFFECT_CANCEL_FAILED"), ("error", errorJson err)]
  | .RETRY_TIMER_ELAPSED =>
    jObj [("type", jStr "RETRY_TIMER_ELAPSED")]

def machineSnapshotJson (m : Machine) : String :=
  jObj [
    ("state", jStr (stateToStr m.state)),
    ("outcome", jStr (outcomeToStr m.ctx.outcome)),
    ("shutdownMode", jStr (shutdownModeToStr m.ctx.shutdownMode)),
    ("canControl", jBool m.ctx.permissions.canControl),
    ("canTrade", jBool m.ctx.permissions.canTrade),
    ("cycleId", jOptStr m.ctx.cycleId),
    ("marketAdmission", admissionJson m.ctx.marketAdmission),
    ("lastDecisionCandleClosedAt", jOptInt m.ctx.lastDecisionCandleClosedAt),
    ("clientOrderId", jOptStr m.ctx.clientOrderId),
    ("exchangeOrderId", jOptStr m.ctx.exchangeOrderId),
    ("orderMayBeInFlight", jBool m.ctx.orderMayBeInFlight),
    ("authorizationExpiresAt", jOptInt m.ctx.authorizationExpiresAt),
    ("killRequestId", jOptStr m.ctx.killRequestId),
    ("killCompleted", jBool m.ctx.killCompleted),
    ("terminalFailure", jBool m.ctx.terminalFailure),
    ("lastError", optErrorJson m.ctx.lastError),
    ("attempts", attemptsJson m.ctx.attempts)
  ]

structure CycleScenario where
  id : String
  input : MachineInput := {}
  events : List Event

def recordSteps : Machine → List Event → List String
  | _, [] => []
  | m, ev :: rest =>
    let m' := step m ev
    let item := jObj [
      ("event", eventJson ev),
      ("expected", machineSnapshotJson m')
    ]
    item :: recordSteps m' rest

def cycleScenarioJson (sc : CycleScenario) : String :=
  let m0 := initMachine sc.input
  jObj [
    ("id", jStr sc.id),
    ("input", inputJson sc.input),
    ("steps", jArr (recordSteps m0 sc.events))
  ]

/-! ## Sérialisation `Risk` -/

def sideToStr : OrderSide → String
  | .BUY => "BUY"
  | .SELL => "SELL"

def riskReasonToStr : RiskReasonCode → String
  | .KILL_SWITCH_ACTIVE => "KILL_SWITCH_ACTIVE"
  | .DAILY_LOSS_LIMIT => "DAILY_LOSS_LIMIT"
  | .COOLDOWN_ACTIVE => "COOLDOWN_ACTIVE"
  | .SPOT_SHORT_FORBIDDEN => "SPOT_SHORT_FORBIDDEN"
  | .ORDER_NOTIONAL_LIMIT => "ORDER_NOTIONAL_LIMIT"
  | .POSITION_NOTIONAL_LIMIT => "POSITION_NOTIONAL_LIMIT"
  | .GROSS_EXPOSURE_LIMIT => "GROSS_EXPOSURE_LIMIT"

def riskErrorToStr : RiskError → String
  | .INVALID_RISK_CONFIG => "INVALID_RISK_CONFIG"
  | .INVALID_RISK_SNAPSHOT => "INVALID_RISK_SNAPSHOT"

structure RiskScenario where
  id : String
  intent : OrderIntent
  snapshot : RiskSnapshot
  config : RiskConfig

def riskResultJson : RiskResult → String
  | .err e =>
    jObj [("ok", "false"), ("errorCode", jStr (riskErrorToStr e))]
  | .ok (.rejected r) =>
    jObj [("ok", "true"), ("status", jStr "REJECTED"), ("reasonCode", jStr (riskReasonToStr r))]
  | .ok (.approved d) =>
    jObj [
      ("ok", "true"),
      ("status", jStr "APPROVED"),
      ("stopLossPriceScaled", jInt d.stopLossPriceScaled),
      ("takeProfitPriceScaled", jInt d.takeProfitPriceScaled),
      ("projectedPositionNotional", jInt d.projectedPositionNotional),
      ("projectedGrossExposure", jInt d.projectedGrossExposure)
    ]

def riskScenarioJson (sc : RiskScenario) : String :=
  let res := checkRisk sc.intent sc.snapshot sc.config
  jObj [
    ("id", jStr sc.id),
    ("intent", jObj [
      ("side", jStr (sideToStr sc.intent.side)),
      ("quantity", jInt sc.intent.quantity)
    ]),
    ("snapshot", jObj [
      ("marketPrice", jInt sc.snapshot.marketPrice),
      ("currentPositionQuantity", jInt sc.snapshot.currentPositionQuantity),
      ("otherExposureNotional", jInt sc.snapshot.otherExposureNotional),
      ("dailyPnl", jInt sc.snapshot.dailyPnl),
      ("lastTradeAt", jOptInt sc.snapshot.lastTradeAt),
      ("now", jInt sc.snapshot.now),
      ("killSwitchActive", jBool sc.snapshot.killSwitchActive),
      ("atr", jOptInt sc.snapshot.atr)
    ]),
    ("config", jObj [
      ("maxOrderNotional", jInt sc.config.maxOrderNotional),
      ("maxPositionNotional", jInt sc.config.maxPositionNotional),
      ("maxGrossExposure", jInt sc.config.maxGrossExposure),
      ("maxDailyLoss", jInt sc.config.maxDailyLoss),
      ("cooldownMs", jInt sc.config.cooldownMs),
      ("stopLossBps", jInt sc.config.stopLossBps),
      ("takeProfitBps", jInt sc.config.takeProfitBps),
      ("atrStopLossMultipleBps", jOptInt sc.config.atrStopLossMultipleBps),
      ("atrTakeProfitMultipleBps", jOptInt sc.config.atrTakeProfitMultipleBps),
      ("allowShort", jBool sc.config.allowShort)
    ]),
    ("expected", riskResultJson res)
  ]

/-! ## Corpus de scénarios de conformité -/

def fullPerms : ControlPermissions := { canControl := true, canTrade := true }
def ctrlOnlyPerms : ControlPermissions := { canControl := true, canTrade := false }
def noPerms : ControlPermissions := { canControl := false, canTrade := false }

def reachSubmittingPrefix : List Event := [
  .START_REQUESTED fullPerms,
  .SCHEDULE_SUCCEEDED 1000,
  .ALARM_FIRED "cycle-1" 1000,
  .ACCOUNT_RECONCILED "acc-1",
  .MARKET_DATA_READY "mkt-1" 990 1010,
  .INDICATORS_COMPUTED "ind-1",
  .STRATEGIES_EVALUATED "sig-1",
  .ALLOCATION_COMPLETED "dec-1" 1,
  .RISK_APPROVED,
  .ORDER_INTENT_PERSISTED "cid-1",
  .AUTHORIZATION_READY 121010 1010
]

def reachFetchingPrefix : List Event := reachSubmittingPrefix.take 4

def missingCandle : Event :=
  .MARKET_DATA_FAILED { phase := .marketData, code := .MISSING_EXECUTION_CANDLE, retryable := true }

def cycleScenarios : List CycleScenario := [
  { id := "passive-accept-then-wait"
    events := reachSubmittingPrefix ++ [
      .LIMIT_ACCEPTED "other", .LIMIT_ACCEPTED "cid-1", .PERSIST_SUCCEEDED,
      .SCHEDULE_SUCCEEDED 2000, .ALARM_FIRED "cycle-2" 2000, .ACCOUNT_RECONCILED "acc-2",
      .PASSIVE_WAIT, .PERSIST_SUCCEEDED
    ] },
  { id := "passive-reconcile-lost-response-stop"
    events := reachSubmittingPrefix ++ [
      .ORDER_OUTCOME_UNKNOWN { phase := .execution, code := .ORDER_OUTCOME_UNKNOWN, retryable := false },
      .LIMIT_ACCEPTED "cid-1", .STOP_REQUESTED fullPerms, .PERSIST_SUCCEEDED,
      .EFFECT_CANCELLED, .PERSIST_SUCCEEDED
    ] },
  { id := "passive-revoked-during-submission"
    events := reachSubmittingPrefix ++ [
      .PERMISSION_REVOKED, .LIMIT_ACCEPTED "cid-1", .PERSIST_SUCCEEDED,
      .EFFECT_CANCELLED, .PERSIST_SUCCEEDED
    ] },
  { id := "passive-prior-stop-after-retry"
    input := { lastDecisionCandleClosedAt := some 990 }
    events := reachFetchingPrefix ++ [
      missingCandle, .RETRY_TIMER_ELAPSED, .PAPER_PROTECTION_UPDATED,
      .PRIOR_STOP_REQUIRED "reduce-1" "market" 990 1010, .RISK_REJECTED, .PERSIST_SUCCEEDED
    ] },
  { id := "passive-prior-stop-stale"
    input := { retryLimits := { marketData := 0 } }
    events := reachFetchingPrefix ++ [.PRIOR_STOP_REQUIRED "reduce-1" "market" 990 999999] },
  { id := "passive-missing-candle-terminal"
    input := { retryLimits := { marketData := 1 } }
    events := reachFetchingPrefix ++ [missingCandle, .RETRY_TIMER_ELAPSED, missingCandle, .PERSIST_SUCCEEDED] },
  { id := "passive-invalid-candle-terminal"
    events := reachFetchingPrefix ++ [
      .MARKET_DATA_FAILED { phase := .marketData, code := .INVALID_EXECUTION_CANDLE, retryable := true },
      .PERSIST_SUCCEEDED
    ] },
  { id := "passive-settlement-storage-terminal"
    events := reachFetchingPrefix ++ [
      .MARKET_DATA_FAILED { phase := .persistence, code := .PERSISTENCE_FAILURE, retryable := true },
      .PERSIST_SUCCEEDED
    ] },
  { id := "nominal-order-confirmed-and-duplicate-candle-skipped"
    events := reachSubmittingPrefix ++ [
      .ORDER_CONFIRMED "ex-1",
      .PERSIST_SUCCEEDED,
      .SCHEDULE_SUCCEEDED 2000,
      .ALARM_FIRED "cycle-2" 2000,
      .ACCOUNT_RECONCILED "acc-2",
      .MARKET_DATA_READY "mkt-dup" 990 2005,
      .PERSIST_SUCCEEDED
    ] },
  { id := "start-and-control-permissions-denied"
    events := [
      .START_REQUESTED noPerms,
      .START_REQUESTED ctrlOnlyPerms,
      .KILL_SWITCH_ENGAGED noPerms "ks-denied",
      .KILL_SWITCH_ENGAGED fullPerms "   "
    ] },
  { id := "duplicate-alarm-rejected-in-waiting"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-dup" 1000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-1" 990 1005,
      .INDICATORS_COMPUTED "ind-1",
      .STRATEGIES_EVALUATED "sig-1",
      .ALLOCATION_COMPLETED "dec-0" 0,
      .PERSIST_SUCCEEDED,
      .SCHEDULE_SUCCEEDED 2000,
      .ALARM_FIRED "cycle-dup" 2000
    ] },
  { id := "stale-market-data-retry-exhaustion-no-action"
    input := { retryLimits := { marketData := 1 }, maxMarketStalenessMs := 5000 }
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 10000,
      .ALARM_FIRED "cycle-stale" 10000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-stale-1" 1000 10010,
      .RETRY_TIMER_ELAPSED,
      .MARKET_DATA_READY "mkt-stale-2" 1000 10020,
      .PERSIST_SUCCEEDED
    ] },
  { id := "risk-rejected-persists-and-reschedules"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-risk" 1000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-1" 995 1005,
      .INDICATORS_COMPUTED "ind-1",
      .STRATEGIES_EVALUATED "sig-1",
      .ALLOCATION_COMPLETED "dec-1" 2,
      .RISK_REJECTED,
      .PERSIST_SUCCEEDED
    ] },
  { id := "invalid-jwt-window-retries-then-succeeds"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-jwt" 1000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-1" 990 1010,
      .INDICATORS_COMPUTED "ind-1",
      .STRATEGIES_EVALUATED "sig-1",
      .ALLOCATION_COMPLETED "dec-1" 1,
      .RISK_APPROVED,
      .ORDER_INTENT_PERSISTED "cid-jwt",
      .AUTHORIZATION_READY 122011 1010,
      .RETRY_TIMER_ELAPSED,
      .AUTHORIZATION_READY 121010 1010
    ] },
  { id := "execution-rejection-retries-once-preserving-client-order-id"
    events := reachSubmittingPrefix ++ [
      .ORDER_REJECTED { phase := .execution, code := .ORDER_REJECTED, retryable := true },
      .RETRY_TIMER_ELAPSED,
      .AUTHORIZATION_READY 121500 1500,
      .ORDER_REJECTED { phase := .execution, code := .ORDER_REJECTED, retryable := true },
      .PERSIST_SUCCEEDED
    ] },
  { id := "unknown-order-outcome-reconciles-after-retry"
    events := reachSubmittingPrefix ++ [
      .ORDER_OUTCOME_UNKNOWN { phase := .execution, code := .ORDER_OUTCOME_UNKNOWN, retryable := false },
      .RECONCILIATION_FAILED { phase := .reconciliation, code := .RECONCILIATION_FAILURE, retryable := true },
      .RETRY_TIMER_ELAPSED,
      .ORDER_RECONCILED (some "ex-reconciled"),
      .PERSIST_SUCCEEDED
    ] },
  { id := "unknown-order-reconciled-as-not-found"
    events := reachSubmittingPrefix ++ [
      .ORDER_OUTCOME_UNKNOWN { phase := .execution, code := .ORDER_OUTCOME_UNKNOWN, retryable := false },
      .ORDER_RECONCILED none,
      .PERSIST_SUCCEEDED
    ] },
  { id := "stop-before-submission-cancels-vs-during-submission-reconciles"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-stop-1" 1000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-1" 990 1005,
      .STOP_REQUESTED ctrlOnlyPerms,
      .EFFECT_CANCELLED,
      .PERSIST_SUCCEEDED
    ] ++ (
      reachSubmittingPrefix.map fun ev =>
        match ev with
        | .ALARM_FIRED _ _ => .ALARM_FIRED "cycle-stop-2" 3000
        | .MARKET_DATA_READY _ _ _ => .MARKET_DATA_READY "mkt-2" 2990 3010
        | other => other
    ) ++ [
      .STOP_REQUESTED ctrlOnlyPerms,
      .ORDER_RECONCILED (some "ex-after-stop"),
      .PERSIST_SUCCEEDED
    ] },
  { id := "kill-switch-in-flight-reconciles-cancels-halts-and-resets"
    events := reachSubmittingPrefix ++ [
      .KILL_SWITCH_ENGAGED ctrlOnlyPerms "ks-live-1",
      .ORDER_RECONCILED (some "ex-ks"),
      .PERSIST_SUCCEEDED,
      .EFFECT_CANCELLED,
      .PERSIST_SUCCEEDED,
      .RESET noPerms,
      .RESET ctrlOnlyPerms
    ] },
  { id := "permission-revoked-in-authorizing-cancels-and-halts"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-rev" 1000,
      .ACCOUNT_RECONCILED "acc-1",
      .MARKET_DATA_READY "mkt-1" 990 1010,
      .INDICATORS_COMPUTED "ind-1",
      .STRATEGIES_EVALUATED "sig-1",
      .ALLOCATION_COMPLETED "dec-1" 1,
      .RISK_APPROVED,
      .ORDER_INTENT_PERSISTED "cid-rev",
      .PERMISSION_REVOKED,
      .EFFECT_CANCELLED,
      .PERSIST_SUCCEEDED
    ] },
  { id := "protection-failure-persists-with-retry-then-fails-terminally"
    events := reachSubmittingPrefix ++ [
      .ORDER_PROTECTION_FAILED (some "ex-unprotected")
        { phase := .execution, code := .ORDER_REJECTED, retryable := false },
      .PERSIST_FAILED { phase := .persistence, code := .PERSISTENCE_FAILURE, retryable := true },
      .RETRY_TIMER_ELAPSED,
      .PERSIST_SUCCEEDED,
      .STOP_REQUESTED ctrlOnlyPerms,
      .PERMISSION_REVOKED,
      .RESET ctrlOnlyPerms
    ] },
  { id := "account-reconciliation-failure-persists-and-reschedules"
    events := [
      .START_REQUESTED fullPerms,
      .SCHEDULE_SUCCEEDED 1000,
      .ALARM_FIRED "cycle-accrec" 1000,
      .ACCOUNT_RECONCILIATION_FAILED
        { phase := .reconciliation, code := .AUTHENTICATION_FAILURE, retryable := false },
      .PERSIST_SUCCEEDED
    ] }
]

def baseConfig : RiskConfig := {
  maxOrderNotional := 1000
  maxPositionNotional := 3000
  maxGrossExposure := 5000
  maxDailyLoss := 500
  cooldownMs := 60000
  stopLossBps := 200
  takeProfitBps := 400
  atrStopLossMultipleBps := none
  atrTakeProfitMultipleBps := none
  allowShort := false
}

def baseSnapshot : RiskSnapshot := {
  marketPrice := 100
  currentPositionQuantity := 10
  otherExposureNotional := 1500
  dailyPnl := -100
  lastTradeAt := some 100000
  now := 200000
  killSwitchActive := false
  atr := none
}

def riskScenarios : List RiskScenario := [
  { id := "invalid-config-zero-max-order"
    intent := { side := .BUY, quantity := 5 }
    snapshot := baseSnapshot
    config := { baseConfig with maxOrderNotional := 0 } },
  { id := "invalid-config-stop-loss-bps-10000"
    intent := { side := .BUY, quantity := 5 }
    snapshot := baseSnapshot
    config := { baseConfig with stopLossBps := 10000 } },
  { id := "invalid-snapshot-future-last-trade"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with lastTradeAt := some 200001 }
    config := baseConfig },
  { id := "kill-switch-rejects-standard-buy"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with killSwitchActive := true }
    config := baseConfig },
  { id := "kill-switch-rejects-position-reducing-sell"
    intent := { side := .SELL, quantity := 5 }
    snapshot := { baseSnapshot with killSwitchActive := true }
    config := baseConfig },
  { id := "daily-loss-exact-limit-rejected"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with dailyPnl := -500 }
    config := baseConfig },
  { id := "daily-loss-just-above-limit-approved"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with dailyPnl := -499 }
    config := baseConfig },
  { id := "cooldown-active-one-ms-short-rejected"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with lastTradeAt := some 140001, now := 200000 }
    config := baseConfig },
  { id := "cooldown-exact-boundary-approved"
    intent := { side := .BUY, quantity := 5 }
    snapshot := { baseSnapshot with lastTradeAt := some 140000, now := 200000 }
    config := baseConfig },
  { id := "order-notional-exceeded-rejected"
    intent := { side := .BUY, quantity := 11 }
    snapshot := baseSnapshot
    config := baseConfig },
  { id := "order-notional-exact-boundary-approved"
    intent := { side := .BUY, quantity := 10 }
    snapshot := baseSnapshot
    config := baseConfig },
  { id := "spot-short-from-flat-rejected"
    intent := { side := .SELL, quantity := 1 }
    snapshot := { baseSnapshot with currentPositionQuantity := 0 }
    config := baseConfig },
  { id := "spot-short-oversell-long-rejected"
    intent := { side := .SELL, quantity := 11 }
    snapshot := { baseSnapshot with currentPositionQuantity := 10 }
    config := { baseConfig with maxOrderNotional := 5000 } },
  { id := "allow-short-permits-short-sell-with-inverted-protection"
    intent := { side := .SELL, quantity := 5 }
    snapshot := { baseSnapshot with currentPositionQuantity := 0 }
    config := { baseConfig with allowShort := true } },
  { id := "position-notional-exceeded-rejected"
    intent := { side := .BUY, quantity := 10 }
    snapshot := { baseSnapshot with currentPositionQuantity := 21 }
    config := baseConfig },
  { id := "gross-exposure-exceeded-rejected"
    intent := { side := .BUY, quantity := 10 }
    snapshot := { baseSnapshot with currentPositionQuantity := 15, otherExposureNotional := 2600 }
    config := baseConfig },
  { id := "position-reducing-sell-bypasses-loss-cooldown-and-notional-caps"
    intent := { side := .SELL, quantity := 8 }
    snapshot := {
      baseSnapshot with
      currentPositionQuantity := 10
      dailyPnl := -5000
      lastTradeAt := some 199999
      now := 200000
      otherExposureNotional := 9000
    }
    config := { baseConfig with maxOrderNotional := 100 } },
  { id := "atr-protection-distances-applied-and-clamped"
    intent := { side := .BUY, quantity := 1 }
    snapshot := {
      baseSnapshot with
      marketPrice := 1000
      currentPositionQuantity := 0
      otherExposureNotional := 0
      atr := some 50000
    }
    config := {
      baseConfig with
      maxOrderNotional := 2000
      atrStopLossMultipleBps := some 20000
      atrTakeProfitMultipleBps := some 30000
    } },
  { id := "atr-unclamped-non-divisible-preserves-fractional-bps"
    intent := { side := .BUY, quantity := 1 }
    snapshot := {
      baseSnapshot with
      marketPrice := 3
      currentPositionQuantity := 0
      otherExposureNotional := 0
      atr := some 1
    }
    config := {
      baseConfig with
      atrStopLossMultipleBps := some 20000
      atrTakeProfitMultipleBps := some 40000
    } }
]

def renderAll : String :=
  jObj [
    ("schemaVersion", "1"),
    ("toolchain", jStr "leanprover/lean4:v4.36.0"),
    ("tradingCycleVectors", jArr (cycleScenarios.map cycleScenarioJson)),
    ("riskVectors", jArr (riskScenarios.map riskScenarioJson))
  ]

end OracleJson

def main : IO Unit := do
  IO.println OracleJson.renderAll
