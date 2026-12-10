/-
  DodashFormal.PaperProtection
  Spécification formelle et preuves de la protection des positions paper :
  - INV-PSP1 : monotonie des niveaux de protection (stop-loss et prix extrêmes)
  - INV-PSP4 : symétrie conservatrice SL/TP sur mèches (priorité absolue au SL
    post-entrée et neutralisation des mèches sur la bougie d'entrée).
  Arithmétique entière exacte (`Int`, sans flottants).
-/

namespace DodashFormal.PaperProtection

inductive Side where
  | long
  | short
  deriving DecidableEq, Repr

structure ProtectionState where
  side : Side
  averagePrice : Int
  extremePrice : Int
  stopLossPrice : Int
  takeProfitPrice : Int
  deriving DecidableEq, Repr

inductive WickExitDecision where
  | stopLoss
  | takeProfit
  | none
  deriving DecidableEq, Repr

/-- Mise à jour monotone du prix extrême favorable observé sur la position.
    En `long`, le sommet ne peut que monter (`max`) ; en `short`, le creux ne
    peut que descendre (`min`). -/
def updateExtreme (side : Side) (avg prevExtreme candleExtreme : Int) : Int :=
  match side with
  | .long => max (max avg prevExtreme) candleExtreme
  | .short => min (min avg prevExtreme) candleExtreme

/-- Mise à jour monotone du prix stop-loss de la position.
    En `long`, le stop-loss ne peut jamais reculer (`max`) ; en `short`, il ne
    peut jamais remonter (`min`). -/
def updateStop (side : Side) (prevStop candidateStop : Int) : Int :=
  match side with
  | .long => max prevStop candidateStop
  | .short => min prevStop candidateStop

/-- Évaluation conservatrice de sortie SL/TP sur une bougie :
    - Sur une bougie post-entrée (`isPostEntry = true`), les mèches (`low` / `high`)
      sont évaluées et le stop-loss a priorité stricte sur le take-profit.
    - Sur la bougie d'entrée (`isPostEntry = false`), seul le prix de clôture
      (`close`) est évalué afin d'éviter un faux déclenchement sur une mèche
      antérieure à l'ouverture de position. -/
def evaluateWickExit
    (side : Side)
    (isPostEntry : Bool)
    (low high close sl tp : Int) : WickExitDecision :=
  match side, isPostEntry with
  | .long, true =>
    if low ≤ sl then .stopLoss
    else if high ≥ tp then .takeProfit
    else .none
  | .long, false =>
    if close ≤ sl then .stopLoss
    else if close ≥ tp then .takeProfit
    else .none
  | .short, true =>
    if high ≥ sl then .stopLoss
    else if low ≤ tp then .takeProfit
    else .none
  | .short, false =>
    if close ≥ sl then .stopLoss
    else if close ≤ tp then .takeProfit
    else .none

/-- Théorème 1 (INV-PSP1) : Pour une position `long`, `updateStop` est monotone
    croissante (`≥ prevStop`). -/
theorem long_stop_monotonic (prevStop candidateStop : Int) :
    updateStop .long prevStop candidateStop ≥ prevStop := by
  simp only [updateStop]
  omega

/-- Théorème 2 (INV-PSP1) : Pour une position `short`, `updateStop` est monotone
    décroissante (`≤ prevStop`). -/
theorem short_stop_monotonic (prevStop candidateStop : Int) :
    updateStop .short prevStop candidateStop ≤ prevStop := by
  simp only [updateStop]
  omega

/-- Théorème 3 (INV-PSP1) : Pour une position `long`, `updateExtreme` est monotone
    croissante (`≥ prevExtreme`). -/
theorem long_extreme_monotonic (avg prevExtreme candleExtreme : Int) :
    updateExtreme .long avg prevExtreme candleExtreme ≥ prevExtreme := by
  simp only [updateExtreme]
  omega

/-- Théorème 4 (INV-PSP1) : Pour une position `short`, `updateExtreme` est monotone
    décroissante (`≤ prevExtreme`). -/
theorem short_extreme_monotonic (avg prevExtreme candleExtreme : Int) :
    updateExtreme .short avg prevExtreme candleExtreme ≤ prevExtreme := by
  simp only [updateExtreme]
  omega

/-- Théorème 5 (INV-PSP4) : Sur une bougie post-entrée en `long`, si `low ≤ sl`,
    la décision est toujours `.stopLoss` (même si `high ≥ tp` et `close ≥ tp`). -/
theorem wick_sl_priority_long
    (low high close sl tp : Int)
    (hLow : low ≤ sl) :
    evaluateWickExit .long true low high close sl tp = .stopLoss := by
  unfold evaluateWickExit
  simp [hLow]

/-- Théorème 6 (INV-PSP4) : Sur une bougie post-entrée en `short`, si `high ≥ sl`,
    la décision est toujours `.stopLoss` (même si `low ≤ tp` et `close ≤ tp`). -/
theorem wick_sl_priority_short
    (low high close sl tp : Int)
    (hHigh : high ≥ sl) :
    evaluateWickExit .short true low high close sl tp = .stopLoss := by
  unfold evaluateWickExit
  simp [hHigh]

/-- Théorème 7 (INV-PSP4) : Sur la bougie d'entrée (`isPostEntry = false`) en
    `long`, si `close > sl` et `close < tp`, la décision est `.none` quelles que
    soient les mèches `low` et `high`. -/
theorem entry_candle_no_wick_exit
    (low high close sl tp : Int)
    (hAboveSl : close > sl)
    (hBelowTp : close < tp) :
    evaluateWickExit .long false low high close sl tp = .none := by
  unfold evaluateWickExit
  have hNotSl : ¬ (close ≤ sl) := by omega
  have hNotTp : ¬ (close ≥ tp) := by omega
  simp [hNotSl, hNotTp]

inductive OrderType where
  | market
  | limit
  deriving DecidableEq, Repr

inductive OrderSide where
  | buy
  | sell
  deriving DecidableEq, Repr

/-- INV-PSP8 & INV-PSP9 : condition de traversée intrabar pour les ordres
    `LIMIT_PASSIVE` en backtest. -/
def evaluatePassiveLimitFill
    (orderType : OrderType)
    (side : OrderSide)
    (limitPrice low high : Int) : Bool :=
  match orderType with
  | .market => true
  | .limit =>
    if limitPrice ≤ 0 then false
    else
      match side with
      | .buy => decide (low ≤ limitPrice)
      | .sell => decide (high ≥ limitPrice)

/-- Théorème 8 (INV-PSP8) : un ordre `MARKET` est toujours admis à l'exécution. -/
theorem market_order_always_fills (side : OrderSide) (limitPrice low high : Int) :
    evaluatePassiveLimitFill .market side limitPrice low high = true := by
  rfl

/-- Théorème 9 (INV-PSP8/INV-PSP9) : un ordre `LIMIT BUY` n'est jamais rempli
    si `low > limitPrice`. -/
theorem limit_buy_requires_low_cross
    (limitPrice low high : Int)
    (hNotCrossed : low > limitPrice) :
    evaluatePassiveLimitFill .limit .buy limitPrice low high = false := by
  dsimp only [evaluatePassiveLimitFill]
  split
  · rfl
  · simp [show ¬ (low ≤ limitPrice) by omega]

/-- Théorème 10 (INV-PSP8/INV-PSP9) : un ordre `LIMIT SELL` n'est jamais rempli
    si `high < limitPrice`. -/
theorem limit_sell_requires_high_cross
    (limitPrice low high : Int)
    (hNotCrossed : high < limitPrice) :
    evaluatePassiveLimitFill .limit .sell limitPrice low high = false := by
  dsimp only [evaluatePassiveLimitFill]
  split
  · rfl
  · simp [show ¬ (high ≥ limitPrice) by omega]

end DodashFormal.PaperProtection
