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

