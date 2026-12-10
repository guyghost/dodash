# Modèle de vérification formelle (« Lean-as-Spec »)

Ce modèle définit la couche de spécification formelle et de preuve mathématique
de DoDash dans `models/formal/`. Conformément au principe *Functional Core,
Imperative Shell*, Lean 4 n'est **pas** embarqué dans le runtime Cloudflare
Workers : il sert d'oracle formel de modélisation et de vérification statique
des invariants critiques avant exécution, couplé à un pont de conformité
différentielle exécuté par Vitest contre le code TypeScript de production.

## Périmètre formalisé

Deux noyaux décisionnels portent le risque financier et opérationnel maximal en
mode `live` :

1. **`DodashFormal.TradingCycle`** — sémantique complète des 24 états, des
   gardes, des compteurs de retries et des transitions automatiques (`always`)
   de `tradingCycleMachine` (`models/trading-cycle.machine.ts`).
2. **`DodashFormal.Risk`** — fonction pure de garde-fou pré-exécution
   `checkRisk` (`packages/risk/src/risk.ts`), incluant la priorité des refus,
   l'exemption contrôlée des ordres réduisant l'exposition
   (`isPositionReducingOrder`) et le calcul borné des distances de protection
   (`stopLossPrice`, `takeProfitPrice`).

La bibliothèque utilise uniquement le noyau et la bibliothèque standard Lean 4
(aucune dépendance externe de type Mathlib), garantissant une compilation
déterministe en quelques secondes en local comme en CI.

## Théorèmes et invariants exigés (`0 sorry`, `0 axiom`, `0 unsafe`)

### A. Cycle de trading (`DodashFormal.TradingCycle`)

Un prédicat inductif `SafeMachineState (m : MachineState)` est défini sur tout
état accessible depuis `initState` par application répétée de `step` et prouvé
invariant pour toute trace d'événements arbitraire :

1. **Fraîcheur et unicité de bougie avant indicateurs (Invariant 2)** :
   `m.state = .computingIndicators` implique qu'une admission marché valide
   (`m.ctx.marketAdmission = some adm`) a été enregistrée avec
   `adm.candleClosedAt ≤ adm.triggeredAt`,
   `adm.triggeredAt ≤ adm.evaluatedAt` et
   `adm.evaluatedAt - adm.candleClosedAt ≤ m.ctx.maxMarketStalenessMs`, sans
   rejeu d'une bougie déjà traitée.
2. **Chaîne complète d'autorisation avant soumission d'ordre (Invariants 3, 4, 5)** :
   `m.state = .submittingOrder` implique simultanément :
   - `m.ctx.permissions.canTrade = true` ;
   - `m.ctx.marketAdmission ≠ none` ;
   - `m.ctx.riskApproved = true` (approbation explicite du risque sur le cycle courant) ;
   - `m.ctx.clientOrderId ≠ none` (intention d'ordre persistée avant appel réseau) ;
   - `m.ctx.authorizationExpiresAt ≠ none` (JWT éphémère valide et borné à `≤ 120 000 ms`) ;
   - `m.ctx.orderMayBeInFlight = true`.
3. **Réconciliation obligatoire sur issue inconnue ou arrêt en vol (Invariants 6, 7)** :
   - Depuis `submittingOrder` avec `shutdownMode = .none`, l'événement
     `ORDER_OUTCOME_UNKNOWN` transite exclusivement vers `reconcilingOrder`
     (jamais vers `retryingExecution`, `authorizing` ou `scheduling`).
   - Dès que `shutdownMode ≠ .none` dans `submittingOrder`, la transition
     automatique (`always`) bascule immédiatement vers `reconcilingOrder` et non
     vers `cancelling`.
4. **Bornes strictes des retries par phase** :
   Aucune transition vers un état `retrying*` n'est franchie lorsque le compteur
   de la phase atteint ou dépasse sa limite configurée (`attempts.phase ≥ retryLimits.phase`).
5. **Stabilité des états terminaux (`failed`, `halted`)** :
   Aucun événement autre que `RESET` accompagné de `permissions.canControl = true`
   ne permet de quitter `failed` ou `halted` ; un `RESET` autorisé ramène
   exclusivement à `stopped` avec réinitialisation des jetons, identifiants de
   cycle et permissions.

### B. Garde-fous de risque (`DodashFormal.Risk`)

Le modèle exprime les quantités, prix et limites en arithmétique entière exacte
mise à l'échelle (points de base `10 000` et unités entières exactes), éliminant
tout angle mort lié aux approximations flottantes dans les preuves :

1. **Priorité absolue du Kill-Switch** :
   Pour toute configuration et tout snapshot valides avec
   `killSwitchActive = true`, `checkRisk` retourne
   `ok (.rejected .KILL_SWITCH_ACTIVE)`, y compris pour un ordre réduisant la
   position.
2. **Interdiction absolue du short spot** :
   Lorsque `allowShort = false` et que la quantité projetée après exécution est
   strictement négative, `checkRisk` ne retourne jamais `.approved`, qu'il
   s'agisse d'un ordre réducteur ou non.
3. **Sûreté intégrale de toute décision `APPROVED` (ordre non réducteur)** :
   Si `checkRisk` retourne `ok (.approved d)` pour un ordre qui ne réduit pas la
   position existante, alors simultanément :
   - `snapshot.killSwitchActive = false` ;
   - `snapshot.dailyPnl > -config.maxDailyLoss` ;
   - le délai de cooldown est respecté (`lastTradeAt = none ∨ now - lastTradeAt ≥ cooldownMs`) ;
   - `orderNotional ≤ config.maxOrderNotional` ;
   - `d.projectedPositionNotional ≤ config.maxPositionNotional` ;
   - `d.projectedGrossExposure ≤ config.maxGrossExposure`.
4. **Exemption contrôlée de réduction d'exposition (`isPositionReducingOrder`)** :
   Un ordre `SELL` réduisant une position longue existante sans l'inverser
   (`0 < quantity ≤ currentPositionQuantity`), lorsque `killSwitchActive = false`,
   n'est jamais bloqué par `DAILY_LOSS_LIMIT`, `COOLDOWN_ACTIVE`,
   `ORDER_NOTIONAL_LIMIT`, `POSITION_NOTIONAL_LIMIT` ni `GROSS_EXPOSURE_LIMIT`.
5. **Ordre directionnel des prix de protection** :
   Pour tout ordre `BUY` approuvé, `0 < stopLossPrice < marketPrice` et
   `marketPrice < takeProfitPrice`. Pour tout ordre `SELL` approuvé,
   `marketPrice < stopLossPrice`.

## Pont de conformité Lean ↔ TypeScript et frontière d'effets

Une preuve Lean ne protège la production que si l'implémentation TypeScript ne
peut pas dériver silencieusement de la spécification prouvée :

- L'exécutable natif `dodash-oracle` (`models/formal/Main.lean`) appelle
  directement les fonctions Lean prouvées (`DodashFormal.TradingCycle.runTrace`
  et `DodashFormal.Risk.checkRisk`) sur un corpus déterministe de traces et de
  vecteurs aux limites, et sérialise leurs sorties canoniques dans
  `models/formal/oracle-vectors.json`.
- Les tests Vitest `models/formal-conformance.test.ts` et
  `packages/risk/test/formal-conformance.test.ts` rejouent chaque vecteur contre
  `tradingCycleMachine` (XState v5) et `checkRisk` (`@dodash/risk`) et exigent
  une égalité stricte des états, issues, erreurs, compteurs et montants projetés.
- Le orchestrateur CLI `scripts/verify-formal.mjs` (`pnpm verify:formal`) est
  *fail-closed* :
  1. il scanne tous les fichiers `models/formal/**/*.lean` (hors commentaires)
     et échoue immédiatement si `sorry`, `admit`, `axiom` ou `unsafe` apparaît ;
  2. il compile les preuves et l'oracle via `lake build` ;
  3. il exécute le binaire `dodash-oracle` fraîchement compilé et refuse toute
     dérive entre sa sortie live et `models/formal/oracle-vectors.json` ;
  4. il lance les suites Vitest de conformité en pointant explicitement sur la
     sortie live du binaire Lean.

## Amendement 2026-12-09 — Protection des positions paper (`DodashFormal.PaperProtection`)

La suite de vérification formelle est étendue par le module
`models/formal/DodashFormal/PaperProtection.lean` (importé dans
`models/formal/DodashFormal.lean`), modélisé en arithmétique entière exacte
(`Int`, sans flottants) afin de prouver les invariants **INV-PSP1** (monotonie
des niveaux de protection) et **INV-PSP4** (symétrie conservatrice SL/TP sur
mèches) :

- **Types formalisés** : `Side` (`long` | `short`), `ProtectionState` (`side`,
  `averagePrice`, `extremePrice`, `stopLossPrice`, `takeProfitPrice`),
  `WickExitDecision` (`stopLoss` | `takeProfit` | `none`).
- **Fonctions pures** : `updateExtreme`, `updateStop`, `evaluateWickExit`.
- **7 théorèmes prouvés (`0 sorry`, `0 axiom`, `0 unsafe`)** :
  1. `long_stop_monotonic` (INV-PSP1) :
     `updateStop .long prevStop candidateStop ≥ prevStop`.
  2. `short_stop_monotonic` (INV-PSP1) :
     `updateStop .short prevStop candidateStop ≤ prevStop`.
  3. `long_extreme_monotonic` (INV-PSP1) :
     `updateExtreme .long avg prevExtreme candleExtreme ≥ prevExtreme`.
  4. `short_extreme_monotonic` (INV-PSP1) :
     `updateExtreme .short avg prevExtreme candleExtreme ≤ prevExtreme`.
  5. `wick_sl_priority_long` (INV-PSP4) :
     si `isPostEntry = true` et `low ≤ sl`, `evaluateWickExit .long true low high close sl tp = .stopLoss` (même lorsque `high ≥ tp` et `close ≥ tp`).
  6. `wick_sl_priority_short` (INV-PSP4) :
     si `isPostEntry = true` et `high ≥ sl`, `evaluateWickExit .short true low high close sl tp = .stopLoss` (même lorsque `low ≤ tp` et `close ≤ tp`).
  7. `entry_candle_no_wick_exit` (INV-PSP4) :
     si `isPostEntry = false`, `close > sl` et `close < tp` (en `long`), `evaluateWickExit .long false low high close sl tp = .none` quelles que soient les mèches `low` et `high`.
