# Politique pure de signaux, sorties et dimensionnement Paper Trading

Statut : normatif (2026-12-09).

## Constat

Jusqu'à la révision `v14`, la politique de trading paper (`v8`–`v14` : filtrage multi-horizon EMA60/180 avec pente 6 barres et bypass cascade ADX, plafond d'étirement basse ADX, filtre leader BTC-USD, anti-climax RSI/ATR, filtre breakout, sorties TP/SL/leader/early-exit, dimensionnement 6 bps basé sur le risque, carnet passif synthétique et plafonnement TP 5m) était embarquée en dur sur ~560 lignes dans `apps/agent/src/interpreter.ts`.

Cette implantation violait trois invariants du projet :
1. **Dérive Backtest ↔ Runtime (`models/README.md` INV-8)** : `@dodash/backtest` n'exécute pas `interpreter.ts`, rendant les règles `v8`–`v14` impossibles à rejouer à l'identique.
2. **Asymétrie optimiste TP vs SL** : en position ouverte, le take-profit se déclenchait sur clôture **ou sur mèche** (`hitTpOnWick`), alors que le stop-loss n'était évalué **que sur clôture** (`last.close`), créant un biais favorable sur le PnL simulé.
3. **Duplication & constantes rigides** : `effectivePaperProtectionRisk` était dupliqué entre `allocating` et `submittingOrder`, et les seuils de `paper-position-protection.ts` ainsi que la validation de cohérence directionnelle de `normalizePaperPositionProtection` étaient figés ou incomplets.

## Résolution pure

Aucun I/O, aucune horloge implicite, aucune dépendance à `@dodash/domain` (types structurels purs compatibles).

```ts
export interface PaperSignalPolicyConfig {
  readonly fiveMinuteTakeProfitCapBps: number;
  readonly fiveMinuteAtrTakeProfitMultipleCap: number;
  readonly earlyExitBpsOneMinute: number;
  readonly earlyExitBpsMultiMinute: number;
  readonly rsiExitFloorBpsOneMinute: number;
  readonly rsiExitFloorBpsMultiMinute: number;
  readonly postCloseCooldownMsOneMinute: number;
  readonly postCloseCooldownBarsMultiMinute: number;
  readonly trendEmaPeriodOneMinute: number;
  readonly trendEmaPeriodMultiMinute: number;
  readonly trendEmaBufferBpsMultiMinute: number;
  readonly trendEmaSlopeLagBars: number;
  readonly boxStretchMaxAdx: number;
  readonly boxStretchMaxBps: number;
  readonly climaxRsiHighOneMinute: number;
  readonly climaxRsiHighMultiMinute: number;
  readonly climaxRsiLowOneMinute: number;
  readonly climaxRsiLowMultiMinute: number;
  readonly climaxAtrMultOneMinute: number;
  readonly climaxAtrMultMultiMinute: number;
  readonly cascadeMinAdx: number;
  readonly cascadeDiRatio: number;
  readonly cascadeClimaxRsiHigh: number;
  readonly cascadeClimaxRsiLow: number;
  readonly cascadeClimaxAtrMult: number;
  readonly riskBudgetEquityRatio: number;
  readonly minRiskBudgetUsd: number;
  readonly minStopDistancePct: number;
  readonly syntheticPassiveHalfSpreadBps: number;
}

export const resolveEffectivePaperProtectionRisk = <
  TRisk extends {
    readonly stopLossBps: number;
    readonly takeProfitBps: number;
    readonly atrStopLossMultiple?: number;
    readonly atrTakeProfitMultiple?: number;
  },
>(
  timeframeMs: number,
  risk: TRisk,
  policy?: Partial<PaperSignalPolicyConfig>,
): TRisk => ...;

export const resolvePaperPassiveBook = (input: {
  readonly fetchedBook: PaperOrderBookTop | null;
  readonly executionMode: string;
  readonly executionStyle?: "MARKET" | "LIMIT_PASSIVE";
  readonly lastClose: number;
  readonly syntheticHalfSpreadBps?: number;
}): PaperOrderBookTop | null => ...;

export const evaluatePaperOpenPositionExit = <TSignal extends PaperPolicySignal>(
  input: PaperOpenPositionExitInput<TSignal>,
): PaperOpenPositionExitDecision<TSignal> => ...;

export const filterPaperEntrySignals = <TSignal extends PaperPolicySignal>(
  input: PaperEntryFilterInput<TSignal>,
): readonly PaperScaledSignal<TSignal>[] => ...;

export const computePaperRiskBasedAllocationBounds = (
  input: PaperRiskBoundsInput,
): PaperRiskBounds => ...;
```

### Amendement `paper-position-protection.ts` (2026-12-09)

1. `normalizePaperPositionProtection` rejette en plus tout plan persisté dont `stopLossPrice <= 0`, `takeProfitPrice <= 0`, ou dont le `takeProfitPrice` contredit la direction de la position (`LONG`: `takeProfitPrice <= averagePrice` ; `SHORT`: `takeProfitPrice >= averagePrice`).
2. `resolvePaperPositionProtection` accepte un champ optionnel `options?: Partial<PaperPositionProtectionOptions>` exposant les seuils de trailing et de stale stop decay, avec pour valeurs par défaut exactement les constantes `v11`/`v12` existantes.

## Décisions d'état et effets de bord

- Aucune nouvelle phase XState n'est introduite.
- L'événement existant `PAPER_PROTECTION_UPDATED` doit être émis **à la fois** sur `submittingOrder → CONFIRMED` **et** sur `reconcilingOrder → CONFIRMED` en mode paper position-aware afin d'éviter toute perte d'ancrage de protection après réconciliation.
- En mode portefeuille multi-produits, le produit leader (`BTC-USD`, s'il est configuré) doit être ordonnancé en premier dans la passe de cycle afin que les altcoins reçoivent des `leaderIndicators` frais du même cycle (et non du cycle précédent pour les tickers triés alphabétiquement avant `BTC-USD`).

## Invariants

1. **INV-PSP1 (Symétrie conservatrice mèche SL/TP)** : sur toute bougie post-entrée (`last.start + candleDurationMs > enteredAt`), une mèche atteignant le stop-loss (`LONG`: `last.low <= stopLossPrice` ; `SHORT`: `last.high >= stopLossPrice`) déclenche `PAPER_STOP_LOSS` ou `PAPER_TRAILING_STOP` avec `forceMarketExecution: true`. Si une même bougie touche simultanément le SL et le TP sur mèche, le SL l'emporte toujours (règle *worst-case first*).
2. **INV-PSP2 (Exclusion de la bougie d'entrée)** : aucune sortie sur mèche (ni SL ni TP) ne peut se déclencher sur une bougie antérieure ou égale à la bougie d'entrée (`isPostEntryCandle === false`).
3. **INV-PSP3 (Parité de plafonnement TP 5m)** : `allocating` et `submittingOrder`/`reconcilingOrder` appellent tous `resolveEffectivePaperProtectionRisk` — aucune divergence possible sur le plafond 5m (`105 bps` / `2.5× ATR`).
4. **INV-PSP4 (Monotonie de la protection)** : `resolvePaperPositionProtection` ne relâche jamais un stop déjà resserré (`LONG`: `next.stopLossPrice >= prev.stopLossPrice` ; `SHORT`: `next.stopLossPrice <= prev.stopLossPrice`) et rejette tout plan directionnellement invalide à la normalisation.
5. **INV-PSP5 (Pureté et déterminisme)** : à entrées identiques, toutes les fonctions de `paper-signal-policy.ts` retournent des résultats figés (`Object.freeze`) strictement déterministes, réutilisables sans modification par `apps/agent` et `packages/backtest`.
6. **INV-PSP6 (Collatéral short et budget de risque borné)** : pour une ouverture paper flat, `effectiveMaxDecisionNotional <= maxDecisionNotional` et `freeCollateral >= 0` (ségrégation 2× du notionnel short).
7. **INV-PSP7 (Réconciliation cohérente)** : un ordre paper confirmé par `reconcilingOrder` met à jour `paperProtection` exactement comme `submittingOrder`.

## Vérification requise

1. `evaluatePaperOpenPositionExit` :
   - LONG & SHORT : SL déclenché sur mèche post-entrée (`last.low <= stopLossPrice` / `last.high >= stopLossPrice`) même si `last.close` rebondit au-dessus/en-dessous du stop, avec `forceMarketExecution: true`.
   - LONG & SHORT : bougie post-entrée touchant à la fois mèche SL et mèche TP ⇒ **SL prioritaire** (jamais TP).
   - Bougie d'entrée (`isPostEntryCandle === false`) : mèche SL et mèche TP ignorées.
   - TP déclenché sur mèche post-entrée lorsque le SL n'est pas touché ⇒ `PAPER_TAKE_PROFIT` + `wickTakeProfitPrice`.
   - Retournement leader BTC ⇒ `PAPER_LEADER_REVERSAL`.
   - Filtrage early-exit et exception RSI extrême.
2. `filterPaperEntrySignals` :
   - Cooldown post-clôture bloque toutes les entrées.
   - Pente EMA60 6 barres, bypass cascade ADX (`>= 36`), plafond box stretch (`> 60 bps` sous `ADX < 32`), filtre leader BTC, anti-climax, filtre fakeout breakout, hook RSI.
3. `resolveEffectivePaperProtectionRisk` :
   - Plafonne `takeProfitBps` à `105` et `atrTakeProfitMultiple` à `2.5` sur `300_000 ms`, inchangé sur `60_000 ms` et `900_000 ms`.
4. `resolvePaperPassiveBook` :
   - Conserve `fetchedBook` s'il existe ; applique `syntheticHalfSpreadBps` en paper `LIMIT_PASSIVE` si absent.
5. `computePaperRiskBasedAllocationBounds` :
   - Collatéral libre short (`cash - 2 * |qty| * close`) borné à `>= 0` ; plafonnement `6 bps` de l'équité marquée en position flat.
6. `normalizePaperPositionProtection` :
   - Rejette `stopLossPrice <= 0`, `takeProfitPrice <= 0`, et `takeProfitPrice` inversé par rapport à `averagePrice`.
   - Supporte `options` personnalisées dans `resolvePaperPositionProtection`.

## Amendement 2026-12-09 — Condition de traversée pour les ordres `LIMIT_PASSIVE`

### Constat

Lors du backtest `packages/backtest/src/replay.ts` avec `executionStyle: "LIMIT_PASSIVE"`, un ordre `LIMIT` placé à `bestBid` (BUY) ou `bestAsk` (SELL) était exécuté inconditionnellement à `limitPrice` sur la bougie suivante, même lorsque le marché n'atteignait jamais `limitPrice`. En conséquence, élargir `syntheticPassiveHalfSpreadBps` améliorait artificiellement le PnL simulé.

### Résolution pure

```ts
export interface PaperPassiveLimitFillInput {
  readonly orderType: "MARKET" | "LIMIT";
  readonly side: "BUY" | "SELL";
  readonly limitPrice: number | null;
  readonly executionCandle: {
    readonly open: number;
    readonly high: number;
    readonly low: number;
    readonly close: number;
  };
}

export type PaperPassiveLimitFillDecision =
  | { readonly filled: true; readonly fillPrice: number | null }
  | {
      readonly filled: false;
      readonly reason: "LIMIT_NOT_CROSSED" | "INVALID_LIMIT_PRICE";
    };

export const evaluatePaperPassiveLimitFill = (
  input: PaperPassiveLimitFillInput,
): PaperPassiveLimitFillDecision => ...;
```

- `MARKET` ⇒ `{ filled: true, fillPrice: null }` (exécution au prix d'ouverture de la bougie d'exécution).
- `LIMIT` avec `limitPrice` absent ou `<= 0` ou non fini ⇒ `{ filled: false, reason: "INVALID_LIMIT_PRICE" }`.
- `LIMIT` `BUY` ⇒ rempli ssi `executionCandle.low <= limitPrice` (`{ filled: true, fillPrice: limitPrice }`), sinon `{ filled: false, reason: "LIMIT_NOT_CROSSED" }`.
- `LIMIT` `SELL` ⇒ rempli ssi `executionCandle.high >= limitPrice` (`{ filled: true, fillPrice: limitPrice }`), sinon `{ filled: false, reason: "LIMIT_NOT_CROSSED" }`.
- Un ordre `LIMIT` non rempli sur la bougie d'exécution expire (pas de carnet fantôme persistant).

### Invariants ajoutés

8. **INV-PSP8 (Traversée obligatoire `LIMIT_PASSIVE`)** : aucun ordre `LIMIT` ne peut être exécuté en backtest si la bougie d'exécution ne touche pas `limitPrice` (`low <= limitPrice` pour BUY, `high >= limitPrice` pour SELL).
9. **INV-PSP9**. Sans stop prioritaire, une limite valide expire uniquement si BUY sous le bas ou SELL au-dessus du haut. Un gap favorable conserve le prix limite. Dans [le rejeu NEXT_PRIMARY_CLOSE](paper-passive-order.md), la bougie d'exécution est la bougie primaire suivante complète et le stop antérieur prime sur la limite. Le mode historique utilise toujours la première sous-bougie.

### Vérification requise (amendement)

- `evaluatePaperPassiveLimitFill` :
  - `MARKET` toujours rempli (`filled: true, fillPrice: null`).
  - `LIMIT` invalide (`null`, `0`, `-1`, `NaN`) ⇒ `INVALID_LIMIT_PRICE`.
  - `LIMIT BUY` : `low <= limitPrice` ⇒ rempli ; `low > limitPrice` ⇒ `LIMIT_NOT_CROSSED`.
  - `LIMIT SELL` : `high >= limitPrice` ⇒ rempli ; `high < limitPrice` ⇒ `LIMIT_NOT_CROSSED`.
- `packages/backtest/src/replay.ts` : un ordre `LIMIT_PASSIVE` dont `limitPrice` n'est pas touché par la bougie d'exécution suivante ne génère aucun fill.

## Amendement 2026-12-15 — Mode ATR-adaptatif multi-horizon et normalisation de la confiance

Statut : normatif (2026-12-15), opt-in (`atrAdaptiveMode: false` par défaut).

### Constat (campagne comparative du 15 décembre 2026)

L'étude sur 5 000 bougies Hyperliquid (`5m`, `15m`, `1h`) de `docs/analysis/paper-optimization-2026-12-15.md` a mis en évidence deux blocages structurels lors du changement d'horizon ou d'augmentation du budget de risque :

1. **Écrasement de la confiance brute par le prix (`Verrou 2`)** : `breakout` (`|close - boundary| / boundary`) et `ema-cross` (`|emaFast - emaSlow| / emaSlow`) produisent des ratios de `1` à `30 bps` (`1e-4` à `3e-3`), soit `0,10` à `0,23` après `POWER_QUARTER`. Multiplié par `targetSignalNotional = 4 000 $` dans `allocateSignals`, l'ordre demandé plafonne à `400–850 $` même lorsque `riskBudgetEquityRatio` est porté à `50 bps` (`50 $` par stop).
2. **Seuils en points de base fixes calibrés pour le `5m`** : sur `15m` et `1h` (où `1 ATR` vaut `80–180 bps`), `boxStretchMaxBps = 60` bloque les cassures de canal `20` barres tant que `ADX < 32` (ne laissant passer que les fins de mouvement), tandis que `trailActivateBpsMultiMinute = 60` (`~0,5 × ATR` en `1h`) et `earlyExitBpsMultiMinute = 45` coupent les gagnants dans le bruit intrabougie alors que les perdants subissent `1,8 × ATR` (`PF = 0,35` en `15m` OOS, `PF = 0,74` malgré `50,8 %` de win rate en `1h` OOS).

### Résolution pure (opt-in rétrocompatible)

Extensions optionnelles de `PaperSignalPolicyConfig`, `PaperScaledSignal` et `PaperPositionProtectionOptions` :

```ts
export interface PaperSignalPolicyConfig {
  // ... champs existants inchangés ...
  readonly atrAdaptiveMode: boolean;             // défaut false
  readonly atrBoxStretchMultiple: number;        // défaut 3.2
  readonly atrEarlyExitMultiple: number;         // défaut 1.3
}

export interface PaperScaledSignal<
  TSignal extends PaperPolicySignal = PaperPolicySignal,
> {
  readonly signal: TSignal;
  readonly sizeMultiplier: number;
  readonly confidenceOverride?: number;
}

export interface PaperPositionProtectionOptions {
  // ... champs existants inchangés ...
  readonly atrAdaptiveTrailing: boolean;              // défaut false
  readonly trailActivateAtrMultiple: number;          // défaut 1.8
  readonly trailTier2AtrMultiple: number;             // défaut 2.7
  readonly trailMinLockAtrMultipleTier1: number;      // défaut 0.50
  readonly trailMinLockAtrMultipleTier2: number;      // défaut 1.35
  readonly staleMaxPeakAtrMultiple: number;           // défaut 1.1
}

export const resolveEffectivePaperProtectionOptions = (
  policy?: Partial<PaperSignalPolicyConfig>,
  protectionOptions?: Partial<PaperPositionProtectionOptions>,
): Partial<PaperPositionProtectionOptions> | undefined => ...;
```

Règles lorsque `atrAdaptiveMode === true` (ou `atrAdaptiveTrailing === true` pour le trailing) :

1. **Confiance adimensionnelle (`filterPaperEntrySignals`)** : pour un signal actif (`BUY`/`SELL`) accepté en ouverture flat :
   - `breakout` (lorsque `atr > 0` et `boundary > 0`) : `excessAtr = |last.close - boundary| / atr` ; `confidenceOverride = clamp(0.60 + 0.40 * min(1, excessAtr), 0.60, 1.00)`.
   - `ema-cross` : `adxScore = clamp((ind.trendStrength - 18) / 22, 0, 1)` ; `emaSpreadAtr = atr > 0 ? min(1, |ind.emaFast - ind.emaSlow| / atr) : 0` ; `confidenceOverride = clamp(0.60 + 0.25 * adxScore + 0.15 * emaSpreadAtr, 0.60, 1.00)`.
   - Autres stratégies (`rsi-reversion`) : `confidenceOverride` omis (confiance native conservée).
2. **Corridor `boxStretch` et `earlyExit` indexés sur l'ATR** :
   - En multi-minute (`!isOneMinute`) avec `atr > 0` et `trendEma > 0`, le plafond d'étirement sous `ADX < boxStretchMaxAdx` vaut `max(boxStretchMaxBps, atrBoxStretchMultiple * (atr / trendEma) * 10_000)`.
   - Dans `evaluatePaperOpenPositionExit`, en multi-minute avec `indicators?.atr > 0` et `averagePrice > 0`, le seuil `earlyExitBps` de filtrage des signaux inverses vaut `max(earlyExitBpsMultiMinute, atrEarlyExitMultiple * (indicators.atr / averagePrice) * 10_000)`.
3. **Trailing stop indexé sur l'ATR (`resolvePaperPositionProtection`)** :
   - En multi-minute lorsque `atrAdaptiveTrailing === true`, `atr > 0` et `averagePrice > 0`, soit `atrBps = (atr / averagePrice) * 10_000` :
     - `effectiveTrailActivateBps = max(trailActivateBpsMultiMinute, trailActivateAtrMultiple * atrBps)` ;
     - `effectiveTier2GainBps = max(trailTier2GainBpsMultiMinute, trailTier2AtrMultiple * atrBps)` ;
     - `effectiveMinLockTier1Bps = max(trailMinLockBpsTier1MultiMinute, trailMinLockAtrMultipleTier1 * atrBps)` ;
     - `effectiveMinLockTier2Bps = max(trailMinLockBpsTier2MultiMinute, trailMinLockAtrMultipleTier2 * atrBps)` ;
     - `effectiveStaleMaxPeakBps = max(staleMaxPeakGainBps, staleMaxPeakAtrMultiple * atrBps)`.

### Invariants ajoutés

10. **INV-PSP10 (Bit-identité par défaut)** : lorsque `atrAdaptiveMode` est absent ou `false` et `atrAdaptiveTrailing` est absent ou `false`, toutes les fonctions de `paper-signal-policy.ts`, `paper-position-protection.ts`, `interpreter.ts` et `replay.ts` produisent des résultats strictement identiques (aucun `confidenceOverride` émis).
11. **INV-PSP11 (Confiance bornée et déterministe)** : tout `confidenceOverride` émis appartient à `[0.60, 1.00]` et ne dépend que des bougies closes et des indicateurs de la bougie de décision.
12. **INV-PSP12 (Invariance de monotonie sous ATR variable)** : même avec `atrAdaptiveTrailing === true` et une hausse brutale d'ATR sur une bougie ultérieure faisant repasser `peakGainBps` sous `effectiveTrailActivateBps`, `resolvePaperPositionProtection` ne relâche jamais un `stopLossPrice` déjà resserré (`INV-PSP4` préservé).
13. **INV-PSP13 (Parité Backtest ↔ Runtime)** : `replay.ts` et `interpreter.ts` appliquent identiquement `confidenceOverride` et `resolveEffectivePaperProtectionOptions`.
14. **INV-PSP14 (Séparation budget de risque / autorisation short)** : dans `computePaperRiskBasedAllocationBounds`, le champ optionnel `riskBudgetSizing?: boolean` gouverne le plafonnement d'ouverture à plat par `riskBudgetEquityRatio` indépendamment de `allowPaperShort` (défaut : `input.allowPaperShort`). La ségrégation du collatéral short (`freeCollateral`) reste exclusivement liée à `allowPaperShort && positionQuantity < 0`. Côté `replay.ts` et `interpreter.ts` (strictement lorsque `executionMode === "paper"` en runtime), `riskBudgetSizing` vaut par défaut `allowPaperShort || policy?.riskBudgetEquityRatio !== undefined` (surchargeable explicitement dans `BacktestConfig.paperSignalPolicy.riskBudgetSizing`), préservant à l'identique les tests spot historiques sans `riskBudgetSizing`/`riskBudgetEquityRatio` et les modes `live`/`perp`, tout en permettant d'isoler l'ablation long-only (`allowShort: false`) sans lever le plafond de risque par trade.

### Vérification requise (amendement 2026-12-15)

- Bit-identité lorsque `atrAdaptiveMode` / `atrAdaptiveTrailing` sont omis ou `false`.
- `computePaperRiskBasedAllocationBounds` :
  - avec `allowPaperShort: false` et `riskBudgetSizing` omis, `effectiveMaxDecisionNotional === maxDecisionNotional` ;
  - avec `allowPaperShort: false` et `riskBudgetSizing: true` à plat, `effectiveMaxDecisionNotional <= maxDecisionNotional` (plafonné par `riskBudgetUsd / stopDistPct`) avec `freeCollateral === cash`.
- `filterPaperEntrySignals` avec `atrAdaptiveMode: true` :
  - débloque une entrée `breakout` / `ema-cross` sur bougie `1h` à `180 bps` de `EMA60` lorsque `ATR = 100 bps` (`180 <= 3.2 * 100 = 320 bps`), alors que le mode par défaut la bloquait (`180 > 60 bps`) ;
  - émet `confidenceOverride` dans `[0.60, 1.00]` pour `breakout` et `ema-cross`, et n'émet aucun override pour `rsi-reversion`.
- `evaluatePaperOpenPositionExit` avec `atrAdaptiveMode: true` : filtre une sortie stratégie inverse à `+80 bps` lorsque `ATR = 100 bps` (`80 <= 1.3 * 100 = 130 bps`).
- `resolvePaperPositionProtection` avec `atrAdaptiveTrailing: true` :
  - n'active pas le trailing à `+80 bps` lorsque `ATR = 100 bps` (`80 < 1.8 * 100 = 180 bps`), mais l'active à `+200 bps` ;
  - préserve strictement la monotonie du stop-loss si l'ATR double sur la bougie suivante.
- `packages/backtest` : avec `atrAdaptiveMode: true`, augmenter `riskBudgetEquityRatio` de `6 bps` à `30 bps` fait effectivement croître le notionnel exécuté au-delà du plafond historique de `~600–800 $`.
- `packages/backtest` : avec `allowShort: false` et `riskBudgetSizing: true` (ou `policy.riskBudgetEquityRatio` renseigné), les ouvertures à plat sont bornées par le budget de risque sans déduire de collatéral short.


## Amendement 2026-12-19 — P0.4, extension de INV-PSP8/9

Sous NEXT_PRIMARY_CLOSE explicitement admis en paper 5 min, appliquer au runtime la même bougie primaire complète, les mêmes inégalités de contact, prix limite et priorité du stop que dans le rejeu. T+D est la date effective et la nouvelle ancre de protection, sauf réduction partielle qui conserve la protection antérieure. La clôture à T+D est éligible, pas les mèches précédant une ouverture. IMMEDIATE demeure inchangé.

Vérification requise : tests PR1–PR3, dont les deux gaps et le cas BTC du 11 décembre. Voir [contrat et essais PR1–PR5](paper-passive-order.md).
