/-
  DodashFormal.Risk
  Spécification formelle et preuves des garde-fous de `packages/risk/src/risk.ts`.
  Arithmétique entière exacte (points de base : 10_000 = 100%).
-/

namespace DodashFormal.Risk

inductive OrderSide where
  | BUY
  | SELL
  deriving DecidableEq, Repr

structure OrderIntent where
  side : OrderSide
  quantity : Int
  deriving DecidableEq, Repr

structure RiskConfig where
  maxOrderNotional : Int
  maxPositionNotional : Int
  maxGrossExposure : Int
  maxDailyLoss : Int
  cooldownMs : Int
  stopLossBps : Int
  takeProfitBps : Int
  atrStopLossMultipleBps : Option Int := none
  atrTakeProfitMultipleBps : Option Int := none
  allowShort : Bool := false
  deriving DecidableEq, Repr

structure RiskSnapshot where
  marketPrice : Int
  currentPositionQuantity : Int
  otherExposureNotional : Int
  dailyPnl : Int
  lastTradeAt : Option Int := none
  now : Int
  killSwitchActive : Bool
  atr : Option Int := none
  deriving DecidableEq, Repr

inductive RiskReasonCode where
  | KILL_SWITCH_ACTIVE
  | DAILY_LOSS_LIMIT
  | COOLDOWN_ACTIVE
  | SPOT_SHORT_FORBIDDEN
  | ORDER_NOTIONAL_LIMIT
  | POSITION_NOTIONAL_LIMIT
  | GROSS_EXPOSURE_LIMIT
  deriving DecidableEq, Repr

structure ApprovedDecision where
  /-- Prix stop-loss mis à l'échelle × 10_000 (`stopLossPrice * 10_000`). -/
  stopLossPriceScaled : Int
  /-- Prix take-profit mis à l'échelle × 10_000 (`takeProfitPrice * 10_000`). -/
  takeProfitPriceScaled : Int
  projectedPositionNotional : Int
  projectedGrossExposure : Int
  deriving DecidableEq, Repr

inductive RiskDecision where
  | approved (decision : ApprovedDecision)
  | rejected (reasonCode : RiskReasonCode)
  deriving DecidableEq, Repr

inductive RiskError where
  | INVALID_RISK_CONFIG
  | INVALID_RISK_SNAPSHOT
  deriving DecidableEq, Repr

inductive RiskResult where
  | ok (decision : RiskDecision)
  | err (error : RiskError)
  deriving DecidableEq, Repr

def maxAtrStopDistanceBps : Int := 9999
def maxAtrTakeDistanceBps : Int := 99999
def bpsScale : Int := 10000

def absInt (x : Int) : Int :=
  if x ≥ 0 then x else -x

def validOptionalPositive : Option Int → Bool
  | none => true
  | some v => decide (v > 0)

def validLastTradeAt (lastTradeAt : Option Int) (now : Int) : Bool :=
  match lastTradeAt with
  | none => true
  | some t => decide (t ≥ 0 ∧ t ≤ now)

def validConfig (c : RiskConfig) : Bool :=
  decide (c.maxOrderNotional > 0) &&
  decide (c.maxPositionNotional > 0) &&
  decide (c.maxGrossExposure > 0) &&
  decide (c.maxDailyLoss > 0) &&
  decide (c.cooldownMs ≥ 0) &&
  decide (c.stopLossBps > 0) &&
  decide (c.takeProfitBps > 0) &&
  decide (c.stopLossBps < 10000) &&
  decide (c.takeProfitBps < 100000) &&
  validOptionalPositive c.atrStopLossMultipleBps &&
  validOptionalPositive c.atrTakeProfitMultipleBps

def validSnapshot (s : RiskSnapshot) : Bool :=
  decide (s.marketPrice > 0) &&
  decide (s.otherExposureNotional ≥ 0) &&
  decide (s.now ≥ 0) &&
  validLastTradeAt s.lastTradeAt s.now &&
  validOptionalPositive s.atr

def isPositionReducingOrder (intent : OrderIntent) (currentPositionQuantity : Int) : Bool :=
  match intent.side with
  | .SELL =>
    decide (currentPositionQuantity > 0 ∧ intent.quantity > 0 ∧ intent.quantity ≤ currentPositionQuantity)
  | .BUY =>
    decide (currentPositionQuantity < 0 ∧ intent.quantity > 0 ∧ intent.quantity ≤ absInt currentPositionQuantity)

def cooldownActive (lastTradeAt : Option Int) (now : Int) (cooldownMs : Int) : Bool :=
  match lastTradeAt with
  | none => false
  | some t => decide (now - t < cooldownMs)

/-- Calcule les écarts de protection mis à l'échelle × 10_000 (`marketPrice * distance * 10_000`)
    sans division entière : `marketPrice` se simplifie exactement dans le terme ATR
    (`marketPrice * ((atr * multipleBps) / marketPrice) = atr * multipleBps`). -/
def resolveProtectionDeltasScaled (s : RiskSnapshot) (c : RiskConfig) : Int × Int :=
  let minStopDelta := s.marketPrice * c.stopLossBps
  let minTakeDelta := s.marketPrice * c.takeProfitBps
  match s.atr, c.atrStopLossMultipleBps, c.atrTakeProfitMultipleBps with
  | some atrVal, some stopMultBps, some takeMultBps =>
    let stopDelta :=
      min (max (atrVal * stopMultBps) minStopDelta) (s.marketPrice * maxAtrStopDistanceBps)
    let takeDelta :=
      min (max (atrVal * takeMultBps) minTakeDelta) (s.marketPrice * maxAtrTakeDistanceBps)
    (stopDelta, takeDelta)
  | _, _, _ =>
    (minStopDelta, minTakeDelta)

def signedQuantity (intent : OrderIntent) : Int :=
  match intent.side with
  | .BUY => intent.quantity
  | .SELL => -intent.quantity

def checkRisk (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig) : RiskResult :=
  if !(validConfig c) then
    .err .INVALID_RISK_CONFIG
  else if !(validSnapshot s) then
    .err .INVALID_RISK_SNAPSHOT
  else if s.killSwitchActive then
    .ok (.rejected .KILL_SWITCH_ACTIVE)
  else
    let reducing := isPositionReducingOrder intent s.currentPositionQuantity
    if !reducing && decide (s.dailyPnl ≤ -c.maxDailyLoss) then
      .ok (.rejected .DAILY_LOSS_LIMIT)
    else if !reducing && cooldownActive s.lastTradeAt s.now c.cooldownMs then
      .ok (.rejected .COOLDOWN_ACTIVE)
    else
      let orderNotional := intent.quantity * s.marketPrice
      if !reducing && decide (orderNotional > c.maxOrderNotional) then
        .ok (.rejected .ORDER_NOTIONAL_LIMIT)
      else
        let projQty := s.currentPositionQuantity + signedQuantity intent
        if !c.allowShort && decide (projQty < 0) then
          .ok (.rejected .SPOT_SHORT_FORBIDDEN)
        else
          let projPosNotional := absInt projQty * s.marketPrice
          if !reducing && decide (projPosNotional > c.maxPositionNotional) then
            .ok (.rejected .POSITION_NOTIONAL_LIMIT)
          else
            let projGross := s.otherExposureNotional + projPosNotional
            if !reducing && decide (projGross > c.maxGrossExposure) then
              .ok (.rejected .GROSS_EXPOSURE_LIMIT)
            else
              let (stopDelta, takeDelta) := resolveProtectionDeltasScaled s c
              let marketScaled := s.marketPrice * bpsScale
              let stopPriceScaled :=
                match intent.side with
                | .BUY => marketScaled - stopDelta
                | .SELL => marketScaled + stopDelta
              let takePriceScaled :=
                match intent.side with
                | .BUY => marketScaled + takeDelta
                | .SELL => marketScaled - takeDelta
              .ok (.approved {
                stopLossPriceScaled := stopPriceScaled
                takeProfitPriceScaled := takePriceScaled
                projectedPositionNotional := projPosNotional
                projectedGrossExposure := projGross
              })

/-! ## Théorèmes de sûreté financière -/

/-- Théorème 1 : Le kill-switch a priorité absolue sur toute décision (même réductrice). -/
theorem kill_switch_always_rejects
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (hc : validConfig c = true) (hs : validSnapshot s = true)
    (hkill : s.killSwitchActive = true) :
    checkRisk intent s c = .ok (.rejected .KILL_SWITCH_ACTIVE) := by
  simp [checkRisk, hc, hs, hkill]

/-- Théorème 2 : Une vente ou opération résultant en une position short spot (`allowShort = false`)
    n'est jamais approuvée, même si d'autres gardes sont franchies. -/
theorem spot_short_never_approved
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (d : ApprovedDecision)
    (hshort : c.allowShort = false)
    (hneg : s.currentPositionQuantity + signedQuantity intent < 0) :
    checkRisk intent s c ≠ .ok (.approved d) := by
  unfold checkRisk
  by_cases hc : validConfig c = true
  · by_cases hs : validSnapshot s = true
    · by_cases hk : s.killSwitchActive = true
      · simp [hc, hs, hk]
      · simp only [hc, hs, hk, Bool.not_true, Bool.false_eq_true, ↓reduceIte]
        by_cases h1 : (!isPositionReducingOrder intent s.currentPositionQuantity &&
            decide (s.dailyPnl ≤ -c.maxDailyLoss)) = true
        · simp [h1]
        · simp only [h1, Bool.false_eq_true, ↓reduceIte]
          by_cases h2 : (!isPositionReducingOrder intent s.currentPositionQuantity &&
              cooldownActive s.lastTradeAt s.now c.cooldownMs) = true
          · simp [h2]
          · simp only [h2, Bool.false_eq_true, ↓reduceIte]
            by_cases h3 : (!isPositionReducingOrder intent s.currentPositionQuantity &&
                decide (intent.quantity * s.marketPrice > c.maxOrderNotional)) = true
            · simp [h3]
            · have hnegDec : decide (s.currentPositionQuantity + signedQuantity intent < 0) = true :=
                decide_eq_true hneg
              simp [h3, hshort, hnegDec]
    · simp [hc, hs]
  · simp [hc]

/-- Théorème 3 : Toute approbation d'un ordre non réducteur satisfait simultanément
    la validité config/snapshot, l'absence de kill-switch, la limite de perte journalière,
    le cooldown, la limite par ordre, la limite par position et l'exposition brute maximale. -/
theorem approved_non_reducing_satisfies_all_bounds
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (d : ApprovedDecision)
    (hnonred : isPositionReducingOrder intent s.currentPositionQuantity = false)
    (happ : checkRisk intent s c = .ok (.approved d)) :
    validConfig c = true ∧
    validSnapshot s = true ∧
    s.killSwitchActive = false ∧
    s.dailyPnl > -c.maxDailyLoss ∧
    cooldownActive s.lastTradeAt s.now c.cooldownMs = false ∧
    intent.quantity * s.marketPrice ≤ c.maxOrderNotional ∧
    (c.allowShort = true ∨ s.currentPositionQuantity + signedQuantity intent ≥ 0) ∧
    d.projectedPositionNotional ≤ c.maxPositionNotional ∧
    d.projectedGrossExposure ≤ c.maxGrossExposure := by
  unfold checkRisk at happ
  by_cases hc : validConfig c = true
  · simp only [hc, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
    by_cases hs : validSnapshot s = true
    · simp only [hs, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
      cases hk : s.killSwitchActive
      · simp only [hk, Bool.false_eq_true, ↓reduceIte, hnonred, Bool.not_false,
          Bool.true_and] at happ
        by_cases hloss : s.dailyPnl ≤ -c.maxDailyLoss
        · simp [decide_eq_true hloss] at happ
        · have hlossF : decide (s.dailyPnl ≤ -c.maxDailyLoss) = false :=
            decide_eq_false hloss
          simp only [hlossF, Bool.false_eq_true, ↓reduceIte] at happ
          cases hcd : cooldownActive s.lastTradeAt s.now c.cooldownMs
          · simp only [hcd, Bool.false_eq_true, ↓reduceIte] at happ
            by_cases hord : intent.quantity * s.marketPrice > c.maxOrderNotional
            · simp [decide_eq_true hord] at happ
            · have hordF : decide (intent.quantity * s.marketPrice > c.maxOrderNotional) = false :=
                decide_eq_false hord
              simp only [hordF, Bool.false_eq_true, ↓reduceIte] at happ
              by_cases hshortGate : (!c.allowShort &&
                  decide (s.currentPositionQuantity + signedQuantity intent < 0)) = true
              · simp [hshortGate] at happ
              · simp only [hshortGate, Bool.false_eq_true, ↓reduceIte] at happ
                by_cases hpos :
                    absInt (s.currentPositionQuantity + signedQuantity intent) * s.marketPrice >
                    c.maxPositionNotional
                · simp [decide_eq_true hpos] at happ
                · have hposF : decide
                      (absInt (s.currentPositionQuantity + signedQuantity intent) * s.marketPrice >
                        c.maxPositionNotional) = false := decide_eq_false hpos
                  simp only [hposF, Bool.false_eq_true, ↓reduceIte] at happ
                  by_cases hgross :
                      s.otherExposureNotional +
                      absInt (s.currentPositionQuantity + signedQuantity intent) * s.marketPrice >
                      c.maxGrossExposure
                  · simp [decide_eq_true hgross] at happ
                  · have hgrossF : decide
                        (s.otherExposureNotional +
                          absInt (s.currentPositionQuantity + signedQuantity intent) * s.marketPrice >
                          c.maxGrossExposure) = false := decide_eq_false hgross
                    simp only [hgrossF, Bool.false_eq_true, ↓reduceIte] at happ
                    injection happ with hdec
                    injection hdec with hd
                    subst hd
                    have hshortOr :
                        c.allowShort = true ∨
                        s.currentPositionQuantity + signedQuantity intent ≥ 0 := by
                      cases hallow : c.allowShort
                      · right
                        by_cases hlt : s.currentPositionQuantity + signedQuantity intent < 0
                        · exfalso
                          apply hshortGate
                          simp [hallow, decide_eq_true hlt]
                        · omega
                      · left; rfl
                    dsimp only
                    refine ⟨hc, hs, rfl, by omega, rfl, by omega, hshortOr, by omega, by omega⟩
          · simp [hcd] at happ
      · simp [hk] at happ
    · simp [hs] at happ
  · simp [hc] at happ

/-- Théorème 4 : Un ordre `SELL` strictement positif réduisant une position longue existante
    (`0 < qty ≤ pos`) avec config/snapshot valides et kill-switch inactif est toujours approuvé
    (exempté des blocages de perte journalière, cooldown et plafonds notionnels). -/
theorem position_reducing_sell_always_approved
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (hc : validConfig c = true) (hs : validSnapshot s = true)
    (hnokill : s.killSwitchActive = false)
    (hside : intent.side = .SELL)
    (hpos : s.currentPositionQuantity > 0)
    (hqtyPos : intent.quantity > 0)
    (hqtyLe : intent.quantity ≤ s.currentPositionQuantity) :
    ∃ d, checkRisk intent s c = .ok (.approved d) := by
  have hred : isPositionReducingOrder intent s.currentPositionQuantity = true := by
    simp [isPositionReducingOrder, hside, hpos, hqtyPos, hqtyLe]
  have hprojNonneg : ¬ (s.currentPositionQuantity + signedQuantity intent < 0) := by
    simp [signedQuantity, hside]
    omega
  have hprojDec : decide (s.currentPositionQuantity + signedQuantity intent < 0) = false :=
    decide_eq_false hprojNonneg
  unfold checkRisk
  simp [hc, hs, hnokill, hred, hprojDec]

private theorem mul_lt_mul_of_pos_left_int {a b c : Int} (h : b < c) (ha : 0 < a) :
    a * b < a * c := by
  have hdiff : 0 < c - b := by omega
  have hprod : 0 < a * (c - b) := Int.mul_pos ha hdiff
  have hexpand : a * (c - b) = a * c - a * b := Int.mul_sub a c b
  omega

/-- Lemme auxiliaire : `validConfig` et `marketPrice > 0` garantissent des écarts de
    protection strictement bornés sans troncature. -/
theorem protection_deltas_bounded
    (s : RiskSnapshot) (c : RiskConfig)
    (hc : validConfig c = true) (hmkt : 0 < s.marketPrice) :
    let (stopDelta, takeDelta) := resolveProtectionDeltasScaled s c
    0 < stopDelta ∧ stopDelta < s.marketPrice * bpsScale ∧ 0 < takeDelta := by
  have hcBounds : c.stopLossBps > 0 ∧ c.stopLossBps < 10000 ∧ c.takeProfitBps > 0 := by
    unfold validConfig at hc
    revert hc
    simp only [Bool.and_eq_true, decide_eq_true_eq]
    intro h
    rcases h with ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨_, _⟩, _⟩, _⟩, _⟩, hstopPos⟩, htakePos⟩, hstopLt⟩, _⟩, _⟩, _⟩
    exact ⟨hstopPos, hstopLt, htakePos⟩
  rcases hcBounds with ⟨hstopPos, hstopLt, htakePos⟩
  have hminStopPos : 0 < s.marketPrice * c.stopLossBps := Int.mul_pos hmkt hstopPos
  have hminStopLt : s.marketPrice * c.stopLossBps < s.marketPrice * bpsScale :=
    mul_lt_mul_of_pos_left_int (by unfold bpsScale; omega) hmkt
  have hmaxStopPos : 0 < s.marketPrice * maxAtrStopDistanceBps :=
    Int.mul_pos hmkt (by unfold maxAtrStopDistanceBps; omega)
  have hmaxStopLt : s.marketPrice * maxAtrStopDistanceBps < s.marketPrice * bpsScale :=
    mul_lt_mul_of_pos_left_int (by unfold maxAtrStopDistanceBps bpsScale; omega) hmkt
  have hminTakePos : 0 < s.marketPrice * c.takeProfitBps := Int.mul_pos hmkt htakePos
  have hmaxTakePos : 0 < s.marketPrice * maxAtrTakeDistanceBps :=
    Int.mul_pos hmkt (by unfold maxAtrTakeDistanceBps; omega)
  unfold resolveProtectionDeltasScaled
  cases s.atr <;> cases c.atrStopLossMultipleBps <;> cases c.atrTakeProfitMultipleBps <;> simp
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · exact ⟨hminStopPos, hminStopLt, hminTakePos⟩
  · refine ⟨?_, ?_, ?_⟩ <;> omega

/-- Théorème 5 : Pour tout achat (`BUY`) approuvé, les prix de protection encadrent
    strictement le prix marché et restent strictement positifs :
    `0 < stopLossPrice < marketPrice < takeProfitPrice`. -/
theorem approved_buy_protection_ordering
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (d : ApprovedDecision)
    (hbuy : intent.side = .BUY)
    (happ : checkRisk intent s c = .ok (.approved d)) :
    0 < d.stopLossPriceScaled ∧
    d.stopLossPriceScaled < s.marketPrice * bpsScale ∧
    s.marketPrice * bpsScale < d.takeProfitPriceScaled := by
  unfold checkRisk at happ
  by_cases hc : validConfig c = true
  · simp only [hc, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
    by_cases hs : validSnapshot s = true
    · simp only [hs, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
      have hmkt : 0 < s.marketPrice := by
        unfold validSnapshot at hs
        revert hs
        simp only [Bool.and_eq_true, decide_eq_true_eq]
        intro h
        exact h.1.1.1.1
      have hbounds := protection_deltas_bounded s c hc hmkt
      cases hk : s.killSwitchActive
      · simp only [hk, Bool.false_eq_true, ↓reduceIte] at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        subst happ
        simp only [hbuy]
        rcases hdist : resolveProtectionDeltasScaled s c with ⟨stopDelta, takeDelta⟩
        rw [hdist] at hbounds
        simp only at hbounds
        omega
      · simp [hk] at happ
    · simp [hs] at happ
  · simp [hc] at happ

/-- Théorème 6 : Pour toute vente (`SELL`) approuvée, le stop-loss est strictement
    au-dessus du prix marché (`marketPrice < stopLossPrice`). -/
theorem approved_sell_stop_above_market
    (intent : OrderIntent) (s : RiskSnapshot) (c : RiskConfig)
    (d : ApprovedDecision)
    (hsell : intent.side = .SELL)
    (happ : checkRisk intent s c = .ok (.approved d)) :
    s.marketPrice * bpsScale < d.stopLossPriceScaled := by
  unfold checkRisk at happ
  by_cases hc : validConfig c = true
  · simp only [hc, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
    by_cases hs : validSnapshot s = true
    · simp only [hs, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at happ
      have hmkt : 0 < s.marketPrice := by
        unfold validSnapshot at hs
        revert hs
        simp only [Bool.and_eq_true, decide_eq_true_eq]
        intro h
        exact h.1.1.1.1
      have hbounds := protection_deltas_bounded s c hc hmkt
      cases hk : s.killSwitchActive
      · simp only [hk, Bool.false_eq_true, ↓reduceIte] at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        split at happ <;> try simp at happ
        subst happ
        simp only [hsell]
        rcases hdist : resolveProtectionDeltasScaled s c with ⟨stopDelta, takeDelta⟩
        rw [hdist] at hbounds
        simp only at hbounds
        omega
      · simp [hk] at happ
    · simp [hs] at happ
  · simp [hc] at happ

end DodashFormal.Risk
