/-
  DodashFormal.TradingCycle
  Spécification formelle complète (24 états + transitions automatiques `always`)
  et preuves d'invariants de `models/trading-cycle.machine.ts`.
-/

namespace DodashFormal.TradingCycle

inductive State where
  | stopped
  | scheduling
  | retryingSchedule
  | waiting
  | reconcilingAccount
  | retryingAccountReconciliation
  | fetchingMarketData
  | retryingMarketData
  | computingIndicators
  | evaluatingStrategies
  | allocating
  | checkingRisk
  | persistingOrderIntent
  | authorizing
  | retryingAuthorization
  | submittingOrder
  | retryingExecution
  | reconcilingOrder
  | retryingReconciliation
  | cancelling
  | persisting
  | retryingPersistence
  | failed
  | halted
  deriving DecidableEq, Repr

inductive ShutdownMode where
  | none
  | stop
  | killSwitch
  | permissionRevoked
  deriving DecidableEq, Repr

inductive CycleOutcome where
  | IDLE
  | RUNNING
  | NO_ACTION
  | RISK_REJECTED
  | ORDER_PENDING
  | ORDER_EXPIRED
  | ORDER_CONFIRMED
  | ORDER_REJECTED
  | CANCELLED
  | FAILED
  deriving DecidableEq, Repr

inductive WorkflowPhase where
  | schedule
  | marketData
  | indicators
  | strategies
  | allocation
  | risk
  | orderIntent
  | authorization
  | execution
  | reconciliation
  | persistence
  | cancellation
  deriving DecidableEq, Repr

inductive WorkflowErrorCode where
  | CONTROL_PERMISSION_REQUIRED
  | TRADE_PERMISSION_REQUIRED
  | PERMISSION_REVOKED
  | DUPLICATE_ALARM
  | STALE_MARKET_DATA
  | MISSING_EXECUTION_CANDLE
  | INVALID_EXECUTION_CANDLE
  | RATE_LIMITED
  | MARKET_SOURCES_EXHAUSTED
  | NETWORK_UNAVAILABLE
  | INVALID_RESPONSE
  | INVALID_INDICATORS
  | STRATEGY_FAILURE
  | ALLOCATION_FAILURE
  | RISK_FAILURE
  | ORDER_INTENT_FAILURE
  | AUTHENTICATION_FAILURE
  | AUTHORIZATION_EXPIRED
  | ORDER_REJECTED
  | ORDER_OUTCOME_UNKNOWN
  | RECONCILIATION_FAILURE
  | PERSISTENCE_FAILURE
  | SCHEDULE_FAILURE
  | CANCELLATION_FAILURE
  deriving DecidableEq, Repr

structure WorkflowError where
  phase : WorkflowPhase
  code : WorkflowErrorCode
  retryable : Bool
  deriving DecidableEq, Repr

structure ControlPermissions where
  canControl : Bool
  canTrade : Bool
  deriving DecidableEq, Repr

structure RetryLimits where
  schedule : Nat := 3
  marketData : Nat := 3
  authorization : Nat := 2
  execution : Nat := 1
  reconciliation : Nat := 4
  persistence : Nat := 5
  deriving DecidableEq, Repr

structure RetryAttempts where
  schedule : Nat := 0
  marketData : Nat := 0
  authorization : Nat := 0
  execution : Nat := 0
  reconciliation : Nat := 0
  persistence : Nat := 0
  deriving DecidableEq, Repr

structure MarketAdmission where
  cycleId : String
  candleClosedAt : Int
  evaluatedAt : Int
  deriving DecidableEq, Repr

structure MachineInput where
  agentId : String := "agent-formal"
  maxMarketStalenessMs : Int := 90000
  lastDecisionCandleClosedAt : Option Int := none
  retryLimits : RetryLimits := {}
  deriving DecidableEq, Repr

structure Context where
  agentId : String
  permissions : ControlPermissions
  cycleId : Option String
  triggeredAt : Option Int
  nextWakeAt : Option Int
  marketSnapshotId : Option String
  accountSnapshotId : Option String
  lastDecisionCandleClosedAt : Option Int
  marketAdmission : Option MarketAdmission
  indicatorsId : Option String
  signalsId : Option String
  decisionId : Option String
  clientOrderId : Option String
  exchangeOrderId : Option String
  orderMayBeInFlight : Bool
  authorizationExpiresAt : Option Int
  shutdownMode : ShutdownMode
  killRequestId : Option String
  killCompleted : Bool
  outcome : CycleOutcome
  terminalFailure : Bool
  lastError : Option WorkflowError
  maxMarketStalenessMs : Int
  retryLimits : RetryLimits
  attempts : RetryAttempts
  /-- Variable fantôme de preuve : vraie ssi `RISK_APPROVED` a été franchi sur ce cycle. -/
  ghostRiskApproved : Bool
  deriving DecidableEq, Repr

structure Machine where
  state : State
  ctx : Context
  deriving DecidableEq, Repr

inductive Event where
  | PAPER_PROTECTION_UPDATED
  | START_REQUESTED (permissions : ControlPermissions)
  | STOP_REQUESTED (permissions : ControlPermissions)
  | KILL_SWITCH_ENGAGED (permissions : ControlPermissions) (controlId : String)
  | PERMISSION_REVOKED
  | RESET (permissions : ControlPermissions)
  | SCHEDULE_SUCCEEDED (nextWakeAt : Int)
  | SCHEDULE_FAILED (error : WorkflowError)
  | ALARM_FIRED (cycleId : String) (triggeredAt : Int)
  | ACCOUNT_RECONCILED (snapshotId : String)
  | ACCOUNT_RECONCILIATION_FAILED (error : WorkflowError)
  | LIMIT_ACCEPTED (clientOrderId : String)
  | PASSIVE_WAIT
  | PRIOR_STOP_REQUIRED (decisionId snapshotId : String) (candleClosedAt evaluatedAt : Int)
  | MARKET_DATA_READY (snapshotId : String) (candleClosedAt : Int) (evaluatedAt : Int)
  | MARKET_DATA_FAILED (error : WorkflowError)
  | INDICATORS_COMPUTED (indicatorsId : String)
  | INDICATORS_FAILED (error : WorkflowError)
  | STRATEGIES_EVALUATED (signalsId : String)
  | STRATEGIES_FAILED (error : WorkflowError)
  | ALLOCATION_COMPLETED (decisionId : String) (orderCount : Nat)
  | ALLOCATION_FAILED (error : WorkflowError)
  | RISK_APPROVED
  | RISK_REJECTED
  | RISK_FAILED (error : WorkflowError)
  | ORDER_INTENT_PERSISTED (clientOrderId : String)
  | ORDER_INTENT_FAILED (error : WorkflowError)
  | AUTHORIZATION_READY (expiresAt : Int) (issuedAt : Int)
  | AUTHORIZATION_FAILED (error : WorkflowError)
  | ORDER_CONFIRMED (exchangeOrderId : String)
  | ORDER_REJECTED (error : WorkflowError)
  | ORDER_NO_LONGER_NEEDED
  | ORDER_OUTCOME_UNKNOWN (error : WorkflowError)
  | ORDER_PROTECTION_FAILED (exchangeOrderId : Option String) (error : WorkflowError)
  | ORDER_RECONCILED (exchangeOrderId : Option String)
  | RECONCILIATION_FAILED (error : WorkflowError)
  | PERSIST_SUCCEEDED
  | PERSIST_FAILED (error : WorkflowError)
  | EFFECT_CANCELLED
  | EFFECT_CANCEL_FAILED (error : WorkflowError)
  | RETRY_TIMER_ELAPSED
  deriving DecidableEq, Repr

def hasNonWhitespace (s : String) : Bool :=
  s.toList.any (fun ch => !ch.isWhitespace)

def initContext (input : MachineInput) : Context := {
  agentId := input.agentId
  permissions := { canControl := false, canTrade := false }
  cycleId := none
  triggeredAt := none
  nextWakeAt := none
  marketSnapshotId := none
  accountSnapshotId := none
  lastDecisionCandleClosedAt := input.lastDecisionCandleClosedAt
  marketAdmission := none
  indicatorsId := none
  signalsId := none
  decisionId := none
  clientOrderId := none
  exchangeOrderId := none
  orderMayBeInFlight := false
  authorizationExpiresAt := none
  shutdownMode := .none
  killRequestId := none
  killCompleted := false
  outcome := .IDLE
  terminalFailure := false
  lastError := none
  maxMarketStalenessMs := input.maxMarketStalenessMs
  retryLimits := input.retryLimits
  attempts := {}
  ghostRiskApproved := false
}

def initMachine (input : MachineInput := {}) : Machine :=
  { state := .stopped, ctx := initContext input }

/-! ## Gardes -/

def canStart (p : ControlPermissions) : Bool :=
  p.canControl && p.canTrade

def canControlKill (p : ControlPermissions) (controlId : String) : Bool :=
  p.canControl && hasNonWhitespace controlId

def isNewAlarm (ctx : Context) (cycleId : String) : Bool :=
  decide (ctx.cycleId ≠ some cycleId)

def isDuplicateDecisionCandle (ctx : Context) (candleClosedAt : Int) : Bool :=
  match ctx.lastDecisionCandleClosedAt with
  | none => false
  | some last => decide (candleClosedAt ≤ last)

def isFreshMarketData (ctx : Context) (candleClosedAt : Int) (evaluatedAt : Int) : Bool :=
  match ctx.triggeredAt with
  | none => false
  | some trig =>
    decide (trig ≥ 0) &&
    decide (candleClosedAt ≥ 0) &&
    decide (evaluatedAt ≥ trig) &&
    decide (candleClosedAt ≤ trig) &&
    decide (evaluatedAt - candleClosedAt ≤ ctx.maxMarketStalenessMs)

def authorizationIsUsable (expiresAt : Int) (issuedAt : Int) : Bool :=
  decide (expiresAt > issuedAt) && decide (expiresAt - issuedAt ≤ 120000)

/-! ## Actions pures sur le contexte -/

def controlDeniedError : WorkflowError :=
  { phase := .cancellation, code := .CONTROL_PERMISSION_REQUIRED, retryable := false }

def staleMarketError : WorkflowError :=
  { phase := .marketData, code := .STALE_MARKET_DATA, retryable := true }

def authExpiredError : WorkflowError :=
  { phase := .authorization, code := .AUTHORIZATION_EXPIRED, retryable := true }

def permissionRevokedError : WorkflowError :=
  { phase := .execution, code := .PERMISSION_REVOKED, retryable := false }

def duplicateAlarmError : WorkflowError :=
  { phase := .schedule, code := .DUPLICATE_ALARM, retryable := false }

def revokePermissionCtx (ctx : Context) : Context := {
  ctx with
  permissions := { ctx.permissions with canTrade := false }
  shutdownMode := .permissionRevoked
  lastError := some permissionRevokedError
}

def resetContext (ctx : Context) : Context := {
  ctx with
  permissions := { canControl := false, canTrade := false }
  cycleId := none
  triggeredAt := none
  nextWakeAt := none
  marketSnapshotId := none
  marketAdmission := none
  accountSnapshotId := none
  indicatorsId := none
  signalsId := none
  decisionId := none
  clientOrderId := none
  exchangeOrderId := none
  orderMayBeInFlight := false
  authorizationExpiresAt := none
  shutdownMode := .none
  killRequestId := none
  killCompleted := false
  outcome := .IDLE
  terminalFailure := false
  lastError := none
  attempts := {}
  ghostRiskApproved := false
}

/-! ## Transitions automatiques (`always`) et gestionnaires par état -/

def hasAlwaysCancelGuard : State → Bool
  | .scheduling
  | .retryingSchedule
  | .waiting
  | .reconcilingAccount
  | .retryingAccountReconciliation
  | .fetchingMarketData
  | .retryingMarketData
  | .computingIndicators
  | .evaluatingStrategies
  | .allocating
  | .checkingRisk
  | .persistingOrderIntent
  | .authorizing
  | .retryingAuthorization
  | .retryingExecution => true
  | _ => false

def resolveAlways (m : Machine) : Machine :=
  if m.ctx.shutdownMode != .none then
    if m.state == .submittingOrder then
      { m with state := .reconcilingOrder }
    else if hasAlwaysCancelGuard m.state then
      { m with state := .cancelling }
    else
      m
  else
    m

def rootFallback (st : State) (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .STOP_REQUESTED p =>
    if p.canControl then
      { state := st, ctx := { ctx with shutdownMode := .stop } }
    else
      { state := st, ctx := { ctx with lastError := some controlDeniedError } }
  | .KILL_SWITCH_ENGAGED p controlId =>
    if canControlKill p controlId then
      { state := st
        ctx := {
          ctx with
          shutdownMode := .killSwitch
          killRequestId := some controlId
          killCompleted := false
        } }
    else
      { state := st, ctx := { ctx with lastError := some controlDeniedError } }
  | .PERMISSION_REVOKED =>
    { state := st, ctx := revokePermissionCtx ctx }
  | _ => { state := st, ctx := ctx }

def stepStopped (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .START_REQUESTED p =>
    if canStart p then
      { state := .scheduling
        ctx := {
          ctx with
          permissions := p
          marketAdmission := none
          shutdownMode := .none
          killCompleted := false
          outcome := .IDLE
          terminalFailure := false
          lastError := none
          attempts := { ctx.attempts with schedule := 0 }
          ghostRiskApproved := false
        } }
    else
      let code : WorkflowErrorCode :=
        if p.canControl then .TRADE_PERMISSION_REQUIRED else .CONTROL_PERMISSION_REQUIRED
      { state := .stopped
        ctx := { ctx with lastError := some { phase := .schedule, code := code, retryable := false } } }
  | .KILL_SWITCH_ENGAGED p controlId =>
    if canControlKill p controlId then
      { state := .cancelling
        ctx := {
          ctx with
          shutdownMode := .killSwitch
          killRequestId := some controlId
          killCompleted := false
        } }
    else
      { state := .stopped, ctx := { ctx with lastError := some controlDeniedError } }
  | _ => rootFallback .stopped ctx ev

def stepScheduling (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .SCHEDULE_SUCCEEDED nextWakeAt =>
    { state := .waiting
      ctx := { ctx with nextWakeAt := some nextWakeAt, attempts := { ctx.attempts with schedule := 0 } } }
  | .SCHEDULE_FAILED err =>
    if err.retryable && decide (ctx.attempts.schedule < ctx.retryLimits.schedule) then
      { state := .retryingSchedule
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with schedule := ctx.attempts.schedule + 1 }
        } }
    else
      { state := .failed, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .scheduling ctx ev

def stepRetrying (retryState targetState : State) (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .RETRY_TIMER_ELAPSED => { state := targetState, ctx := ctx }
  | _ => rootFallback retryState ctx ev

def stepWaiting (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .ALARM_FIRED cycleId triggeredAt =>
    if isNewAlarm ctx cycleId then
      { state := .reconcilingAccount
        ctx := {
          ctx with
          cycleId := some cycleId
          triggeredAt := some triggeredAt
          marketAdmission := none
          nextWakeAt := none
          marketSnapshotId := none
          accountSnapshotId := none
          indicatorsId := none
          signalsId := none
          decisionId := none
          clientOrderId := none
          exchangeOrderId := none
          orderMayBeInFlight := false
          authorizationExpiresAt := none
          killCompleted := false
          outcome := .RUNNING
          terminalFailure := false
          lastError := none
          attempts := {}
          ghostRiskApproved := false
        } }
    else
      { state := .waiting, ctx := { ctx with lastError := some duplicateAlarmError } }
  | _ => rootFallback .waiting ctx ev

def stepReconcilingAccount (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .ACCOUNT_RECONCILED snapshotId =>
    { state := .fetchingMarketData
      ctx := {
        ctx with
        accountSnapshotId := some snapshotId
        attempts := { ctx.attempts with reconciliation := 0 }
      } }
  | .ACCOUNT_RECONCILIATION_FAILED err =>
    if err.retryable && decide (ctx.attempts.reconciliation < ctx.retryLimits.reconciliation) then
      { state := .retryingAccountReconciliation
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with reconciliation := ctx.attempts.reconciliation + 1 }
        } }
    else
      { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .reconcilingAccount ctx ev

def stepMarketAdmission (ctx : Context) (snapshotId : String) (candleClosedAt evaluatedAt : Int)
    (stopId : Option String) : Machine :=
  if isFreshMarketData ctx candleClosedAt evaluatedAt then
    { state := if stopId.isSome then .checkingRisk else .computingIndicators
      ctx := {
        ctx with
        decisionId := stopId.orElse (fun _ => ctx.decisionId)
        marketSnapshotId := some snapshotId
        marketAdmission := some {
          cycleId := ctx.cycleId.getD ""
          candleClosedAt := candleClosedAt
          evaluatedAt := evaluatedAt
        }
        lastDecisionCandleClosedAt := some (max candleClosedAt (ctx.lastDecisionCandleClosedAt.getD candleClosedAt))
        attempts := { ctx.attempts with marketData := 0 }
      } }
  else if decide (ctx.attempts.marketData < ctx.retryLimits.marketData) then
    { state := .retryingMarketData
      ctx := {
        ctx with
        lastError := some staleMarketError
        attempts := { ctx.attempts with marketData := ctx.attempts.marketData + 1 }
      } }
  else
    { state := .persisting
      ctx := {
        ctx with
        lastError := some staleMarketError
        attempts := { ctx.attempts with marketData := ctx.attempts.marketData + 1 }
        outcome := .NO_ACTION
      } }

def settlementFailed (err : WorkflowError) : Bool :=
  err.code == .INVALID_EXECUTION_CANDLE || err.code == .PERSISTENCE_FAILURE

def stepFetchingMarketData (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .MARKET_DATA_READY snapshotId candleClosedAt evaluatedAt =>
    if isDuplicateDecisionCandle ctx candleClosedAt then
      { state := .persisting
        ctx := {
          ctx with
          marketSnapshotId := some snapshotId
          attempts := { ctx.attempts with marketData := 0 }
          outcome := .NO_ACTION
        } }
    else stepMarketAdmission ctx snapshotId candleClosedAt evaluatedAt none
  | .PRIOR_STOP_REQUIRED did sid candle evalAt =>
    stepMarketAdmission ctx sid candle evalAt (some did)
  | .PASSIVE_WAIT => { state := .persisting, ctx := { ctx with outcome := .NO_ACTION } }
  | .PAPER_PROTECTION_UPDATED => { state := .fetchingMarketData, ctx := ctx }
  | .MARKET_DATA_FAILED err =>
    if !settlementFailed err && err.retryable && decide (ctx.attempts.marketData < ctx.retryLimits.marketData) then
      { state := .retryingMarketData
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with marketData := ctx.attempts.marketData + 1 }
        } }
    else
      let terminal := settlementFailed err || err.code == .MISSING_EXECUTION_CANDLE
      { state := .persisting
        ctx := { ctx with
          lastError := some err
          outcome := .FAILED
          terminalFailure := terminal || ctx.terminalFailure
          orderMayBeInFlight := !terminal && ctx.orderMayBeInFlight } }
  | _ => rootFallback .fetchingMarketData ctx ev

def stepComputingIndicators (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .INDICATORS_COMPUTED indicatorsId =>
    { state := .evaluatingStrategies, ctx := { ctx with indicatorsId := some indicatorsId } }
  | .INDICATORS_FAILED err =>
    { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .computingIndicators ctx ev

def stepEvaluatingStrategies (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .STRATEGIES_EVALUATED signalsId =>
    { state := .allocating, ctx := { ctx with signalsId := some signalsId } }
  | .STRATEGIES_FAILED err =>
    { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .evaluatingStrategies ctx ev

def stepAllocating (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .PAPER_PROTECTION_UPDATED => { state := .allocating, ctx := ctx }
  | .ALLOCATION_COMPLETED decisionId orderCount =>
    if decide (orderCount > 0) then
      { state := .checkingRisk, ctx := { ctx with decisionId := some decisionId } }
    else
      { state := .persisting, ctx := { ctx with decisionId := some decisionId, outcome := .NO_ACTION } }
  | .ALLOCATION_FAILED err =>
    { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .allocating ctx ev

def stepCheckingRisk (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .RISK_APPROVED =>
    if ctx.permissions.canTrade then
      { state := .persistingOrderIntent, ctx := { ctx with ghostRiskApproved := true } }
    else
      { state := .cancelling, ctx := revokePermissionCtx ctx }
  | .RISK_REJECTED =>
    { state := .persisting, ctx := { ctx with outcome := .RISK_REJECTED } }
  | .RISK_FAILED err =>
    { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .checkingRisk ctx ev

def stepPersistingOrderIntent (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .ORDER_INTENT_PERSISTED clientOrderId =>
    { state := .authorizing, ctx := { ctx with clientOrderId := some clientOrderId } }
  | .ORDER_INTENT_FAILED err =>
    { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .persistingOrderIntent ctx ev

def stepAuthorizing (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .AUTHORIZATION_READY expiresAt issuedAt =>
    if authorizationIsUsable expiresAt issuedAt then
      { state := .submittingOrder
        ctx := {
          ctx with
          authorizationExpiresAt := some expiresAt
          orderMayBeInFlight := true
        } }
    else if decide (ctx.attempts.authorization < ctx.retryLimits.authorization) then
      { state := .retryingAuthorization
        ctx := {
          ctx with
          authorizationExpiresAt := none
          lastError := some authExpiredError
          attempts := { ctx.attempts with authorization := ctx.attempts.authorization + 1 }
        } }
    else
      { state := .persisting
        ctx := {
          ctx with
          authorizationExpiresAt := none
          lastError := some authExpiredError
          outcome := .FAILED
        } }
  | .AUTHORIZATION_FAILED err =>
    if err.retryable && decide (ctx.attempts.authorization < ctx.retryLimits.authorization) then
      { state := .retryingAuthorization
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with authorization := ctx.attempts.authorization + 1 }
        } }
    else
      { state := .persisting, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .authorizing ctx ev

def acceptLimit (state : State) (ctx : Context) (cid : String) : Machine :=
  if ctx.clientOrderId == some cid then
    { state := .persisting
      ctx := { ctx with
        outcome := .ORDER_PENDING
        orderMayBeInFlight := false
        exchangeOrderId := none
        authorizationExpiresAt := none } }
  else { state, ctx }

def stepSubmittingOrder (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .LIMIT_ACCEPTED cid => acceptLimit .submittingOrder ctx cid
  | .PAPER_PROTECTION_UPDATED => { state := .submittingOrder, ctx := ctx }
  | .ORDER_CONFIRMED exchangeOrderId =>
    { state := .persisting
      ctx := {
        ctx with
        exchangeOrderId := some exchangeOrderId
        orderMayBeInFlight := false
        outcome := .ORDER_CONFIRMED
      } }
  | .ORDER_REJECTED err =>
    if err.retryable && decide (ctx.attempts.execution < ctx.retryLimits.execution) then
      { state := .retryingExecution
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with execution := ctx.attempts.execution + 1 }
          orderMayBeInFlight := false
          authorizationExpiresAt := none
        } }
    else
      { state := .persisting
        ctx := {
          ctx with
          lastError := some err
          orderMayBeInFlight := false
          outcome := .ORDER_REJECTED
        } }
  | .ORDER_NO_LONGER_NEEDED =>
    { state := .persisting
      ctx := { ctx with orderMayBeInFlight := false, outcome := .NO_ACTION } }
  | .ORDER_OUTCOME_UNKNOWN err =>
    { state := .reconcilingOrder, ctx := { ctx with lastError := some err } }
  | .ORDER_PROTECTION_FAILED exchangeOrderId err =>
    { state := .persisting
      ctx := {
        ctx with
        exchangeOrderId := exchangeOrderId
        orderMayBeInFlight := false
        outcome := .FAILED
        terminalFailure := true
        lastError := some err
      } }
  | _ => rootFallback .submittingOrder ctx ev

def stepReconcilingOrder (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .LIMIT_ACCEPTED cid => acceptLimit .reconcilingOrder ctx cid
  | .PAPER_PROTECTION_UPDATED => { state := .reconcilingOrder, ctx := ctx }
  | .ORDER_RECONCILED exchangeOrderId =>
    let outcome : CycleOutcome :=
      match exchangeOrderId with
      | none => .ORDER_REJECTED
      | some _ => .ORDER_CONFIRMED
    { state := .persisting
      ctx := {
        ctx with
        exchangeOrderId := exchangeOrderId
        orderMayBeInFlight := false
        outcome := outcome
      } }
  | .RECONCILIATION_FAILED err =>
    if err.retryable && decide (ctx.attempts.reconciliation < ctx.retryLimits.reconciliation) then
      { state := .retryingReconciliation
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with reconciliation := ctx.attempts.reconciliation + 1 }
        } }
    else
      { state := .failed, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | .ORDER_PROTECTION_FAILED exchangeOrderId err =>
    { state := .persisting
      ctx := {
        ctx with
        exchangeOrderId := exchangeOrderId
        orderMayBeInFlight := false
        outcome := .FAILED
        terminalFailure := true
        lastError := some err
      } }
  | .ORDER_NO_LONGER_NEEDED =>
    { state := .persisting
      ctx := { ctx with orderMayBeInFlight := false, outcome := .NO_ACTION } }
  | _ => rootFallback .reconcilingOrder ctx ev

def stepCancelling (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .EFFECT_CANCELLED =>
    { state := .persisting
      ctx := {
        ctx with
        outcome := .CANCELLED
        orderMayBeInFlight := false
        killCompleted := (ctx.shutdownMode == .killSwitch) || ctx.killCompleted
      } }
  | .EFFECT_CANCEL_FAILED err =>
    { state := .persisting
      ctx := {
        ctx with
        lastError := some err
        outcome := .FAILED
        terminalFailure := true
        orderMayBeInFlight := false
      } }
  | _ => rootFallback .cancelling ctx ev

def stepPersisting (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .PERSIST_SUCCEEDED =>
    if ctx.terminalFailure then
      { state := .failed, ctx := ctx }
    else if ctx.outcome == .ORDER_PENDING && ctx.shutdownMode != .none then
      { state := .cancelling, ctx := ctx }
    else if ctx.shutdownMode == .stop then
      { state := .stopped, ctx := ctx }
    else if ctx.shutdownMode == .killSwitch && !ctx.killCompleted then
      { state := .cancelling, ctx := ctx }
    else if (ctx.shutdownMode == .killSwitch && ctx.killCompleted) ||
            ctx.shutdownMode == .permissionRevoked then
      { state := .halted, ctx := ctx }
    else
      { state := .scheduling, ctx := ctx }
  | .PERSIST_FAILED err =>
    if err.retryable && decide (ctx.attempts.persistence < ctx.retryLimits.persistence) then
      { state := .retryingPersistence
        ctx := {
          ctx with
          lastError := some err
          attempts := { ctx.attempts with persistence := ctx.attempts.persistence + 1 }
        } }
    else
      { state := .failed, ctx := { ctx with lastError := some err, outcome := .FAILED } }
  | _ => rootFallback .persisting ctx ev

def stepTerminal (terminalState : State) (ctx : Context) (ev : Event) : Machine :=
  match ev with
  | .RESET p =>
    if p.canControl then
      { state := .stopped, ctx := resetContext ctx }
    else
      { state := terminalState, ctx := { ctx with lastError := some controlDeniedError } }
  | _ => rootFallback terminalState ctx ev

def rawStep (m : Machine) (ev : Event) : Machine :=
  match m.state with
  | .stopped => stepStopped m.ctx ev
  | .scheduling => stepScheduling m.ctx ev
  | .retryingSchedule => stepRetrying .retryingSchedule .scheduling m.ctx ev
  | .waiting => stepWaiting m.ctx ev
  | .reconcilingAccount => stepReconcilingAccount m.ctx ev
  | .retryingAccountReconciliation =>
    stepRetrying .retryingAccountReconciliation .reconcilingAccount m.ctx ev
  | .fetchingMarketData => stepFetchingMarketData m.ctx ev
  | .retryingMarketData => stepRetrying .retryingMarketData .fetchingMarketData m.ctx ev
  | .computingIndicators => stepComputingIndicators m.ctx ev
  | .evaluatingStrategies => stepEvaluatingStrategies m.ctx ev
  | .allocating => stepAllocating m.ctx ev
  | .checkingRisk => stepCheckingRisk m.ctx ev
  | .persistingOrderIntent => stepPersistingOrderIntent m.ctx ev
  | .authorizing => stepAuthorizing m.ctx ev
  | .retryingAuthorization => stepRetrying .retryingAuthorization .authorizing m.ctx ev
  | .submittingOrder => stepSubmittingOrder m.ctx ev
  | .retryingExecution => stepRetrying .retryingExecution .authorizing m.ctx ev
  | .reconcilingOrder => stepReconcilingOrder m.ctx ev
  | .retryingReconciliation =>
    stepRetrying .retryingReconciliation .reconcilingOrder m.ctx ev
  | .cancelling => stepCancelling m.ctx ev
  | .persisting => stepPersisting m.ctx ev
  | .retryingPersistence => stepRetrying .retryingPersistence .persisting m.ctx ev
  | .failed => stepTerminal .failed m.ctx ev
  | .halted => stepTerminal .halted m.ctx ev

/-- Fonction de transition complète (événement + résolution synchrone `always`). -/
def step (m : Machine) (ev : Event) : Machine :=
  resolveAlways (rawStep m ev)

/-- Exécution d'une trace d'événements finie. -/
def runTrace (m : Machine) : List Event → Machine
  | [] => m
  | ev :: evs => runTrace (step m ev) evs

/-! ## Invariants inductifs d'accessibilité et théorèmes de sûreté -/

def isPostMarketState : State → Bool
  | .computingIndicators
  | .evaluatingStrategies
  | .allocating
  | .checkingRisk
  | .persistingOrderIntent
  | .authorizing
  | .retryingAuthorization
  | .submittingOrder
  | .retryingExecution => true
  | _ => false

def isPostRiskState : State → Bool
  | .persistingOrderIntent
  | .authorizing
  | .retryingAuthorization
  | .submittingOrder
  | .retryingExecution => true
  | _ => false

def isPostIntentState : State → Bool
  | .authorizing
  | .retryingAuthorization
  | .submittingOrder
  | .retryingExecution => true
  | _ => false

def ValidAdmissionInContext (ctx : Context) : Prop :=
  ∃ trig adm,
    ctx.triggeredAt = some trig ∧
    ctx.marketAdmission = some adm ∧
    trig ≥ 0 ∧
    adm.candleClosedAt ≥ 0 ∧
    adm.evaluatedAt ≥ trig ∧
    adm.candleClosedAt ≤ trig ∧
    adm.evaluatedAt - adm.candleClosedAt ≤ ctx.maxMarketStalenessMs

def SafeCore (m : Machine) : Prop :=
  (isPostMarketState m.state = true → ValidAdmissionInContext m.ctx) ∧
  (isPostRiskState m.state = true →
    m.ctx.ghostRiskApproved = true ∧ m.ctx.permissions.canTrade = true) ∧
  (isPostIntentState m.state = true → m.ctx.clientOrderId.isSome = true) ∧
  (m.state = .submittingOrder →
    m.ctx.authorizationExpiresAt.isSome = true ∧ m.ctx.orderMayBeInFlight = true)

def SafeMachine (m : Machine) : Prop :=
  SafeCore m ∧
  ((hasAlwaysCancelGuard m.state = true ∨ m.state = .submittingOrder) →
    m.ctx.shutdownMode = .none)

private theorem postMarket_implies_always (s : State)
    (h : isPostMarketState s = true) :
    hasAlwaysCancelGuard s = true ∨ s = .submittingOrder := by
  cases s <;> simp [isPostMarketState, hasAlwaysCancelGuard] at h ⊢

private theorem postRisk_implies_always (s : State)
    (h : isPostRiskState s = true) :
    hasAlwaysCancelGuard s = true ∨ s = .submittingOrder := by
  cases s <;> simp [isPostRiskState, hasAlwaysCancelGuard] at h ⊢

private theorem postIntent_implies_always (s : State)
    (h : isPostIntentState s = true) :
    hasAlwaysCancelGuard s = true ∨ s = .submittingOrder := by
  cases s <;> simp [isPostIntentState, hasAlwaysCancelGuard] at h ⊢

private theorem resolveAlways_safe (m : Machine)
    (hcore : m.ctx.shutdownMode = .none → SafeCore m) :
    SafeMachine (resolveAlways m) := by
  unfold resolveAlways
  by_cases hshut : m.ctx.shutdownMode = .none
  · have hshutF : (m.ctx.shutdownMode != .none) = false := by
      simp [hshut]
    simp only [hshutF, Bool.false_eq_true, ↓reduceIte]
    exact ⟨hcore hshut, fun _ => hshut⟩
  · have hne : (m.ctx.shutdownMode != .none) = true := by
      cases hmode : m.ctx.shutdownMode <;> simp_all
    simp only [hne, ↓reduceIte]
    by_cases hsub : m.state = .submittingOrder
    · simp [hsub, SafeMachine, SafeCore, isPostMarketState, isPostRiskState,
        isPostIntentState, hasAlwaysCancelGuard]
    · have hsubB : (m.state == .submittingOrder) = false := by
        cases hs : m.state <;> simp_all
      simp only [hsubB, Bool.false_eq_true, ↓reduceIte]
      cases hguard : hasAlwaysCancelGuard m.state
      · simp only [Bool.false_eq_true, ↓reduceIte]
        refine ⟨⟨?_, ?_, ?_, ?_⟩, ?_⟩
        · intro hm
          rcases postMarket_implies_always m.state hm with hg | hs
          · rw [hg] at hguard; contradiction
          · exact False.elim (hsub hs)
        · intro hr
          rcases postRisk_implies_always m.state hr with hg | hs
          · rw [hg] at hguard; contradiction
          · exact False.elim (hsub hs)
        · intro hi
          rcases postIntent_implies_always m.state hi with hg | hs
          · rw [hg] at hguard; contradiction
          · exact False.elim (hsub hs)
        · intro hs
          exact False.elim (hsub hs)
        · intro hor
          rcases hor with hg | hs
          · rw [hg] at hguard; contradiction
          · exact False.elim (hsub hs)
      · simp [SafeMachine, SafeCore, isPostMarketState, isPostRiskState,
          isPostIntentState, hasAlwaysCancelGuard]

private theorem lastError_update_preserves_safeCore
    (st : State) (ctx : Context) (err : Option WorkflowError)
    (hsafe : SafeCore ⟨st, ctx⟩) :
    SafeCore ⟨st, { ctx with lastError := err }⟩ := by
  rcases hsafe with ⟨h1, h2, h3, h4⟩
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro hm
    rcases h1 hm with ⟨trig, adm, ht, ha, hrest⟩
    exact ⟨trig, adm, ht, ha, hrest⟩
  · intro hr; exact h2 hr
  · intro hi; exact h3 hi
  · intro hs; exact h4 hs

private theorem rootFallback_safeCore_when_no_shutdown
    (st : State) (ctx : Context) (ev : Event)
    (hsafe : SafeCore ⟨st, ctx⟩) :
    (rootFallback st ctx ev).ctx.shutdownMode = .none →
      SafeCore (rootFallback st ctx ev) := by
  unfold rootFallback
  cases ev with
  | STOP_REQUESTED p =>
    cases hctrl : p.canControl
    · simp only [hctrl, Bool.false_eq_true, ↓reduceIte]
      intro _
      exact lastError_update_preserves_safeCore st ctx (some controlDeniedError) hsafe
    · simp [hctrl]
  | KILL_SWITCH_ENGAGED p cid =>
    cases hctrl : canControlKill p cid
    · simp only [hctrl, Bool.false_eq_true, ↓reduceIte]
      intro _
      exact lastError_update_preserves_safeCore st ctx (some controlDeniedError) hsafe
    · simp [hctrl]
  | PERMISSION_REVOKED =>
    simp [revokePermissionCtx]
  | _ =>
    intro _
    exact hsafe

/-- L'état initial satisfait `SafeMachine`. -/
theorem initMachine_safe (input : MachineInput) : SafeMachine (initMachine input) := by
  simp [initMachine, initContext, SafeMachine, SafeCore,
    isPostMarketState, isPostRiskState, isPostIntentState, hasAlwaysCancelGuard]

private theorem stepMarketAdmission_safe (ctx : Context) (snap : String) (candle evalAt : Int)
    (stopId : Option String) :
    let m := stepMarketAdmission ctx snap candle evalAt stopId
    m.ctx.shutdownMode = .none → SafeCore m := by
  dsimp only [stepMarketAdmission]
  by_cases hfresh : isFreshMarketData ctx candle evalAt = true
  · simp only [hfresh, ↓reduceIte]
    intro _
    refine ⟨?_, ?_, ?_, ?_⟩
    · intro _
      unfold isFreshMarketData at hfresh
      cases htrig : ctx.triggeredAt with
      | none => simp [htrig] at hfresh
      | some trig =>
        simp only [htrig, Bool.and_eq_true, decide_eq_true_eq] at hfresh
        rcases hfresh with ⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩
        dsimp only [ValidAdmissionInContext]
        refine ⟨trig, { cycleId := ctx.cycleId.getD "", candleClosedAt := candle, evaluatedAt := evalAt },
          rfl, rfl, h1, h2, h3, h4, h5⟩
    · cases stopId <;> simp [isPostRiskState]
    · cases stopId <;> simp [isPostIntentState]
    · cases stopId <;> simp
  · simp only [hfresh, Bool.false_eq_true, ↓reduceIte]
    by_cases hret : decide (ctx.attempts.marketData < ctx.retryLimits.marketData) = true <;>
      simp [hret, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]

/-- Toute transition `step` préserve `SafeMachine`. -/
theorem step_preserves_safe (m : Machine) (ev : Event) (hsafe : SafeMachine m) :
    SafeMachine (step m ev) := by
  unfold step
  apply resolveAlways_safe
  rcases hsafe with ⟨hcore, _⟩
  rcases m with ⟨st, ctx⟩
  cases st with
  | stopped =>
    unfold rawStep stepStopped
    cases ev with
    | START_REQUESTED p =>
      by_cases h : canStart p = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | KILL_SWITCH_ENGAGED p cid =>
      by_cases h : canControlKill p cid = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .stopped ctx _ hcore
  | scheduling =>
    dsimp only [rawStep, stepScheduling]
    cases ev with
    | SCHEDULE_SUCCEEDED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | SCHEDULE_FAILED err =>
      by_cases h : (err.retryable && decide (ctx.attempts.schedule < ctx.retryLimits.schedule)) = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .scheduling ctx _ hcore
  | retryingSchedule =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingSchedule ctx _ hcore
  | waiting =>
    unfold rawStep stepWaiting
    cases ev with
    | ALARM_FIRED cid trig =>
      by_cases h : isNewAlarm ctx cid = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .waiting ctx _ hcore
  | reconcilingAccount =>
    dsimp only [rawStep, stepReconcilingAccount]
    cases ev with
    | ACCOUNT_RECONCILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ACCOUNT_RECONCILIATION_FAILED err =>
      by_cases h : (err.retryable && decide (ctx.attempts.reconciliation < ctx.retryLimits.reconciliation)) = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .reconcilingAccount ctx _ hcore
  | retryingAccountReconciliation =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingAccountReconciliation ctx _ hcore
  | fetchingMarketData =>
    dsimp only [rawStep, stepFetchingMarketData]
    cases ev with
    | MARKET_DATA_READY snap candle evalAt =>
      by_cases hdup : isDuplicateDecisionCandle ctx candle = true
      · simp [hdup, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
      · simp only [hdup, Bool.false_eq_true, ↓reduceIte]
        exact stepMarketAdmission_safe ctx snap candle evalAt none
    | PRIOR_STOP_REQUIRED did snap candle evalAt =>
      exact stepMarketAdmission_safe ctx snap candle evalAt (some did)
    | PASSIVE_WAIT | PAPER_PROTECTION_UPDATED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | MARKET_DATA_FAILED err =>
      by_cases h : (!settlementFailed err && err.retryable && decide (ctx.attempts.marketData < ctx.retryLimits.marketData)) = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .fetchingMarketData ctx _ hcore
  | retryingMarketData =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingMarketData ctx _ hcore
  | computingIndicators =>
    dsimp only [rawStep, stepComputingIndicators]
    cases ev with
    | INDICATORS_COMPUTED indId =>
      intro _
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      refine ⟨fun _ => ?_, by simp [isPostRiskState], by simp [isPostIntentState], by simp⟩
      rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
      exact ⟨trig, adm, ht, ha, hrest⟩
    | INDICATORS_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .computingIndicators ctx _ hcore
  | evaluatingStrategies =>
    dsimp only [rawStep, stepEvaluatingStrategies]
    cases ev with
    | STRATEGIES_EVALUATED sigId =>
      intro _
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      refine ⟨fun _ => ?_, by simp [isPostRiskState], by simp [isPostIntentState], by simp⟩
      rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
      exact ⟨trig, adm, ht, ha, hrest⟩
    | STRATEGIES_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .evaluatingStrategies ctx _ hcore
  | allocating =>
    dsimp only [rawStep, stepAllocating]
    cases ev with
    | PAPER_PROTECTION_UPDATED =>
      intro _
      exact hcore
    | ALLOCATION_COMPLETED decId cnt =>
      by_cases hcnt : decide (cnt > 0) = true
      · simp only [hcnt, ↓reduceIte]
        intro _
        have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
        refine ⟨fun _ => ?_, by simp [isPostRiskState], by simp [isPostIntentState], by simp⟩
        rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
        exact ⟨trig, adm, ht, ha, hrest⟩
      · simp [hcnt, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ALLOCATION_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .allocating ctx _ hcore
  | checkingRisk =>
    dsimp only [rawStep, stepCheckingRisk]
    cases ev with
    | RISK_APPROVED =>
      cases htrade : ctx.permissions.canTrade
      · simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
      · simp only [↓reduceIte]
        intro _
        have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
        refine ⟨fun _ => ?_, fun _ => ⟨rfl, htrade⟩, by simp [isPostIntentState], by simp⟩
        rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
        exact ⟨trig, adm, ht, ha, hrest⟩
    | RISK_REJECTED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | RISK_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .checkingRisk ctx _ hcore
  | persistingOrderIntent =>
    dsimp only [rawStep, stepPersistingOrderIntent]
    cases ev with
    | ORDER_INTENT_PERSISTED cid =>
      intro _
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      refine ⟨fun _ => ?_, fun _ => hrisk, fun _ => by simp, by simp⟩
      rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
      exact ⟨trig, adm, ht, ha, hrest⟩
    | ORDER_INTENT_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .persistingOrderIntent ctx _ hcore
  | authorizing =>
    dsimp only [rawStep, stepAuthorizing]
    cases ev with
    | AUTHORIZATION_READY exp iss =>
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      have hint := hcore.2.2.1 (by simp [isPostIntentState])
      by_cases hus : authorizationIsUsable exp iss = true
      · simp only [hus, ↓reduceIte]
        intro _
        refine ⟨fun _ => ?_, fun _ => hrisk, fun _ => hint, fun _ => ⟨by simp, rfl⟩⟩
        rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
        exact ⟨trig, adm, ht, ha, hrest⟩
      · simp only [hus, Bool.false_eq_true, ↓reduceIte]
        by_cases hret : decide (ctx.attempts.authorization < ctx.retryLimits.authorization) = true
        · simp only [hret, ↓reduceIte]
          intro _
          refine ⟨fun _ => ?_, fun _ => hrisk, fun _ => hint, by simp⟩
          rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
          exact ⟨trig, adm, ht, ha, hrest⟩
        · simp [hret, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | AUTHORIZATION_FAILED err =>
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      have hint := hcore.2.2.1 (by simp [isPostIntentState])
      by_cases hret : (err.retryable && decide (ctx.attempts.authorization < ctx.retryLimits.authorization)) = true
      · simp only [hret, ↓reduceIte]
        intro _
        refine ⟨fun _ => ?_, fun _ => hrisk, fun _ => hint, by simp⟩
        rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
        exact ⟨trig, adm, ht, ha, hrest⟩
      · simp [hret, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .authorizing ctx _ hcore
  | retryingAuthorization =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      intro _
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      have hint := hcore.2.2.1 (by simp [isPostIntentState])
      refine ⟨fun _ => hadm, fun _ => hrisk, fun _ => hint, by simp⟩
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingAuthorization ctx _ hcore
  | submittingOrder =>
    dsimp only [rawStep, stepSubmittingOrder]
    cases ev with
    | LIMIT_ACCEPTED cid =>
      by_cases h : (ctx.clientOrderId == some cid) = true
      · simp [acceptLimit, h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
      · simp only [acceptLimit, h, Bool.false_eq_true, ↓reduceIte]
        exact fun _ => hcore
    | PAPER_PROTECTION_UPDATED =>
      intro _
      exact hcore
    | ORDER_CONFIRMED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_REJECTED err =>
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      have hint := hcore.2.2.1 (by simp [isPostIntentState])
      by_cases hret : (err.retryable && decide (ctx.attempts.execution < ctx.retryLimits.execution)) = true
      · simp only [hret, ↓reduceIte]
        intro _
        refine ⟨fun _ => ?_, fun _ => hrisk, fun _ => hint, by simp⟩
        rcases hadm with ⟨trig, adm, ht, ha, hrest⟩
        exact ⟨trig, adm, ht, ha, hrest⟩
      · simp [hret, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_NO_LONGER_NEEDED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_OUTCOME_UNKNOWN _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_PROTECTION_FAILED _ _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .submittingOrder ctx _ hcore
  | retryingExecution =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      intro _
      have hadm : ValidAdmissionInContext ctx := hcore.1 (by simp [isPostMarketState])
      have hrisk := hcore.2.1 (by simp [isPostRiskState])
      have hint := hcore.2.2.1 (by simp [isPostIntentState])
      refine ⟨fun _ => hadm, fun _ => hrisk, fun _ => hint, by simp⟩
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingExecution ctx _ hcore
  | reconcilingOrder =>
    dsimp only [rawStep, stepReconcilingOrder]
    cases ev with
    | LIMIT_ACCEPTED cid =>
      by_cases h : (ctx.clientOrderId == some cid) = true
      · simp [acceptLimit, h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
      · simp only [acceptLimit, h, Bool.false_eq_true, ↓reduceIte]
        exact fun _ => hcore
    | PAPER_PROTECTION_UPDATED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_RECONCILED exId =>
      cases exId <;>
        simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | RECONCILIATION_FAILED err =>
      by_cases h : (err.retryable && decide (ctx.attempts.reconciliation < ctx.retryLimits.reconciliation)) = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_PROTECTION_FAILED _ _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | ORDER_NO_LONGER_NEEDED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .reconcilingOrder ctx _ hcore
  | retryingReconciliation =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingReconciliation ctx _ hcore
  | cancelling =>
    dsimp only [rawStep, stepCancelling]
    cases ev with
    | EFFECT_CANCELLED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | EFFECT_CANCEL_FAILED _ =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .cancelling ctx _ hcore
  | persisting =>
    dsimp only [rawStep, stepPersisting]
    cases ev with
    | PERSIST_SUCCEEDED =>
      repeat' split
      all_goals simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | PERSIST_FAILED err =>
      by_cases h : (err.retryable && decide (ctx.attempts.persistence < ctx.retryLimits.persistence)) = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .persisting ctx _ hcore
  | retryingPersistence =>
    dsimp only [rawStep, stepRetrying]
    cases ev with
    | RETRY_TIMER_ELAPSED =>
      simp [SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .retryingPersistence ctx _ hcore
  | failed =>
    unfold rawStep stepTerminal
    cases ev with
    | RESET p =>
      by_cases h : p.canControl = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .failed ctx _ hcore
  | halted =>
    unfold rawStep stepTerminal
    cases ev with
    | RESET p =>
      by_cases h : p.canControl = true <;>
        simp [h, SafeCore, isPostMarketState, isPostRiskState, isPostIntentState]
    | _ =>
      exact rootFallback_safeCore_when_no_shutdown .halted ctx _ hcore

/-- Théorème d'induction sur toute trace d'événements de longueur arbitraire. -/
theorem runTrace_preserves_safe (m : Machine) (evs : List Event) (hsafe : SafeMachine m) :
    SafeMachine (runTrace m evs) := by
  induction evs generalizing m with
  | nil => exact hsafe
  | cons ev rest ih =>
    exact ih (step m ev) (step_preserves_safe m ev hsafe)

/-- Tout état accessible depuis `initMachine` satisfait `SafeMachine`. -/
theorem reachable_safe (input : MachineInput) (evs : List Event) :
    SafeMachine (runTrace (initMachine input) evs) :=
  runTrace_preserves_safe (initMachine input) evs (initMachine_safe input)

/-! ## Corollaires métier directement liés aux invariants de `models/README.md` -/

/-- Invariant 2 : Aucun état accessible ne peut calculer les indicateurs sans données marché
    admises et fraîches (`candleClosedAt ≤ triggeredAt ≤ evaluatedAt` et
    `evaluatedAt - candleClosedAt ≤ maxMarketStalenessMs`). -/
theorem computingIndicators_requires_fresh_market
    (input : MachineInput) (evs : List Event)
    (hst : (runTrace (initMachine input) evs).state = .computingIndicators) :
    ValidAdmissionInContext (runTrace (initMachine input) evs).ctx := by
  have hsafe := reachable_safe input evs
  apply hsafe.1.1
  simp [hst, isPostMarketState]

/-- Invariant 2b : Une bougie déjà traitée (`candleClosedAt ≤ lastDecisionCandleClosedAt`)
    dans `fetchingMarketData` court-circuite immédiatement vers `persisting` (`NO_ACTION`). -/
theorem duplicate_candle_skips_indicators
    (ctx : Context) (snap : String) (candle evalAt : Int) (last : Int)
    (hshut : ctx.shutdownMode = .none)
    (hlast : ctx.lastDecisionCandleClosedAt = some last)
    (hdup : candle ≤ last) :
    let m' := step { state := .fetchingMarketData, ctx := ctx }
      (.MARKET_DATA_READY snap candle evalAt)
    m'.state = .persisting ∧ m'.ctx.outcome = .NO_ACTION := by
  have hdupB : isDuplicateDecisionCandle ctx candle = true := by
    simp [isDuplicateDecisionCandle, hlast, hdup]
  simp [step, rawStep, stepFetchingMarketData, hdupB, resolveAlways, hshut]

/-- Invariants 3, 4, 5 : Tout état accessible atteignant `submittingOrder` possède
    simultanément une admission marché fraîche, l'approbation du risque sur le cycle,
    la permission `canTrade = true`, un `clientOrderId` persisté, un JWT éphémère,
    le marqueur `orderMayBeInFlight = true` et aucun arrêt en attente. -/
theorem submittingOrder_requires_full_safety_chain
    (input : MachineInput) (evs : List Event)
    (hst : (runTrace (initMachine input) evs).state = .submittingOrder) :
    let m := runTrace (initMachine input) evs
    ValidAdmissionInContext m.ctx ∧
    m.ctx.ghostRiskApproved = true ∧
    m.ctx.permissions.canTrade = true ∧
    m.ctx.clientOrderId.isSome = true ∧
    m.ctx.authorizationExpiresAt.isSome = true ∧
    m.ctx.orderMayBeInFlight = true ∧
    m.ctx.shutdownMode = .none := by
  have hsafe := reachable_safe input evs
  rcases hsafe with ⟨⟨h1, h2, h3, h4⟩, h5⟩
  have hpm : isPostMarketState (runTrace (initMachine input) evs).state = true := by
    simp [hst, isPostMarketState]
  have hpr : isPostRiskState (runTrace (initMachine input) evs).state = true := by
    simp [hst, isPostRiskState]
  have hpi : isPostIntentState (runTrace (initMachine input) evs).state = true := by
    simp [hst, isPostIntentState]
  refine ⟨h1 hpm, (h2 hpr).1, (h2 hpr).2, h3 hpi, (h4 hst).1, (h4 hst).2, h5 (Or.inr hst)⟩

/-- Invariant 6 : Une issue d'ordre inconnue depuis `submittingOrder` bascule
    obligatoirement vers `reconcilingOrder` (jamais de retry aveugle). -/
theorem unknown_order_outcome_forces_reconciliation
    (ctx : Context) (err : WorkflowError) :
    (step { state := .submittingOrder, ctx := ctx } (.ORDER_OUTCOME_UNKNOWN err)).state =
      .reconcilingOrder := by
  unfold step rawStep stepSubmittingOrder resolveAlways
  cases ctx.shutdownMode <;> simp [hasAlwaysCancelGuard]

/-- Invariant 7 : Toute demande d'arrêt autorisée (`STOP_REQUESTED`, `KILL_SWITCH_ENGAGED`)
    ou révocation de permission pendant `submittingOrder` force immédiatement
    `reconcilingOrder` et non `cancelling`. -/
theorem shutdown_in_flight_forces_reconciliation
    (ctx : Context) (p : ControlPermissions) (controlId : String)
    (hctrl : p.canControl = true) (hcid : hasNonWhitespace controlId = true) :
    (step { state := .submittingOrder, ctx := ctx } (.STOP_REQUESTED p)).state =
      .reconcilingOrder ∧
    (step { state := .submittingOrder, ctx := ctx } (.KILL_SWITCH_ENGAGED p controlId)).state =
      .reconcilingOrder ∧
    (step { state := .submittingOrder, ctx := ctx } .PERMISSION_REVOKED).state =
      .reconcilingOrder := by
  refine ⟨?_, ?_, ?_⟩
  · simp [step, rawStep, stepSubmittingOrder, rootFallback, hctrl, resolveAlways]
  · simp [step, rawStep, stepSubmittingOrder, rootFallback, canControlKill, hctrl, hcid, resolveAlways]
  · simp [step, rawStep, stepSubmittingOrder, rootFallback, revokePermissionCtx, resolveAlways]

/-- Invariant de retries bornés : lorsque le compteur d'exécution a atteint sa limite,
    `ORDER_REJECTED` ne peut plus transiter vers `retryingExecution`. -/
theorem exhausted_execution_retry_never_retries
    (ctx : Context) (err : WorkflowError)
    (hexhausted : ctx.attempts.execution ≥ ctx.retryLimits.execution) :
    (step { state := .submittingOrder, ctx := ctx } (.ORDER_REJECTED err)).state ≠
      .retryingExecution := by
  have hnotlt : ¬ (ctx.attempts.execution < ctx.retryLimits.execution) := by omega
  have hdec : decide (ctx.attempts.execution < ctx.retryLimits.execution) = false :=
    decide_eq_false hnotlt
  unfold step rawStep stepSubmittingOrder resolveAlways
  cases ctx.shutdownMode <;> simp [hdec, hasAlwaysCancelGuard]

private theorem rootFallback_terminal_preserves_state
    (term : State) (ctx : Context) (ev : Event)
    (hterm : term = .failed ∨ term = .halted) :
    (resolveAlways (rootFallback term ctx ev)).state = term := by
  rcases hterm with rfl | rfl <;>
  · unfold rootFallback resolveAlways
    cases ev with
    | STOP_REQUESTED p =>
      by_cases h : p.canControl = true <;> cases ctx.shutdownMode <;>
        simp [h, hasAlwaysCancelGuard]
    | KILL_SWITCH_ENGAGED p cid =>
      by_cases h : canControlKill p cid = true <;> cases ctx.shutdownMode <;>
        simp [h, hasAlwaysCancelGuard]
    | PERMISSION_REVOKED =>
      simp [revokePermissionCtx, hasAlwaysCancelGuard]
    | _ =>
      cases ctx.shutdownMode <;> simp [hasAlwaysCancelGuard]

/-- Stabilité de `failed` : impossible de quitter `failed` sans `RESET` autorisé (`canControl`). -/
theorem failed_absorbing_without_authorized_reset
    (ctx : Context) (ev : Event) :
    let m' := step { state := .failed, ctx := ctx } ev
    m'.state = .failed ∨
    (∃ p, ev = .RESET p ∧ p.canControl = true ∧ m'.state = .stopped) := by
  cases ev with
  | RESET p =>
    cases hctrl : p.canControl
    · left
      unfold step rawStep stepTerminal resolveAlways
      cases ctx.shutdownMode <;> simp [hctrl, hasAlwaysCancelGuard]
    · right
      refine ⟨p, rfl, hctrl, ?_⟩
      unfold step rawStep stepTerminal resolveAlways
      simp [hctrl, resetContext]
  | _ =>
    left
    unfold step rawStep stepTerminal
    exact rootFallback_terminal_preserves_state .failed ctx _ (Or.inl rfl)

/-- Stabilité de `halted` : impossible de quitter `halted` sans `RESET` autorisé (`canControl`). -/
theorem halted_absorbing_without_authorized_reset
    (ctx : Context) (ev : Event) :
    let m' := step { state := .halted, ctx := ctx } ev
    m'.state = .halted ∨
    (∃ p, ev = .RESET p ∧ p.canControl = true ∧ m'.state = .stopped) := by
  cases ev with
  | RESET p =>
    cases hctrl : p.canControl
    · left
      unfold step rawStep stepTerminal resolveAlways
      cases ctx.shutdownMode <;> simp [hctrl, hasAlwaysCancelGuard]
    · right
      refine ⟨p, rfl, hctrl, ?_⟩
      unfold step rawStep stepTerminal resolveAlways
      simp [hctrl, resetContext]
  | _ =>
    left
    unfold step rawStep stepTerminal
    exact rootFallback_terminal_preserves_state .halted ctx _ (Or.inr rfl)

end DodashFormal.TradingCycle
