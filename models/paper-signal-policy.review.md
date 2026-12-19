# Revue — Politique pure de signaux, sorties et dimensionnement Paper Trading (2026-12-09)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**

## Points validés

- **Pureté et frontières d'architecture** : le module `models/paper-signal-policy.ts` n'importe ni `@dodash/domain` ni I/O ; il opère sur des interfaces structurelles pures compatibles avec `Signal`, `Candle` et `IndicatorSnapshot`, préservant l'invariant de dépendance zéro de `@dodash/models`.
- **Correction du biais optimiste (INV-PSP1)** : traiter le stop-loss sur mèche post-entrée à parité avec le take-profit, et faire primer le SL lorsque les deux bornes sont touchées dans la même bougie, élimine la surestimation structurelle du PnL paper sans bloquer les positions sur la bougie d'entrée (INV-PSP2).
- **Élimination de la duplication et de la dérive Backtest ↔ Runtime (INV-PSP3, INV-PSP5)** : `apps/agent/src/interpreter.ts` délègue intégralement ses ~560 lignes de politique `v8`–`v14` au modèle pur, et `submittingOrder`/`reconcilingOrder` partagent exactement `resolveEffectivePaperProtectionRisk`.
- **Validation renforcée de la protection (INV-PSP4)** : le rejet des `stopLossPrice <= 0`, `takeProfitPrice <= 0` et `takeProfitPrice` directionnellement inversés durcit la restauration fail-closed sans casser aucun plan valide existant ; l'ouverture d'options configurables reste rétrocompatible.
- **Cohérence multi-produits et réconciliation (INV-PSP7)** : l'exécution leader-first (`BTC-USD`) et l'émission de `PAPER_PROTECTION_UPDATED` dans `reconcilingOrder` corrigent deux angles morts réels sans modifier la topologie de la machine XState.

## Limites acceptées

- En mode `LIMIT_PASSIVE` paper sans carnet réel, `syntheticHalfSpreadBps` vaut `0` par défaut afin de préserver la rétrocompatibilité stricte des scénarios existants ; les campagnes exigeant une simulation de spread passif peuvent le configurer explicitement.
- L'ordre intrabar exact entre un plus-bas et un plus-haut sur une même bougie OHLCV étant inconnu, la règle *worst-case first* (SL prioritaire) est volontairement conservatrice.

## Revue de l'amendement du 2026-12-09 — Condition de traversée `LIMIT_PASSIVE`

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**

- **Réalisme d'exécution (INV-PSP8, INV-PSP9)** : exiger `low <= limitPrice` (BUY) et `high >= limitPrice` (SELL) sur la bougie d'exécution élimine le paradoxe observé en backtest où un demi-spread synthétique plus large améliorait le PnL sans risque de non-exécution.
- **Expiration sur 1 bougie** : ne pas conserver d'ordres limites non remplis sur les bougies ultérieures garantit la cohérence avec le cycle sans état d'ordre reposant du runtime paper.
- **Complémentarité avec `INV-PSP1`** : les sorties stop-loss restent forcées en `MARKET`, donc jamais bloquées par la condition de traversée limite.

## Revue de l'amendement du 2026-12-15 — Mode ATR-adaptatif multi-horizon et normalisation de la confiance

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**

- **Absence de régression (INV-PSP10)** : `atrAdaptiveMode` et `atrAdaptiveTrailing` sont désactivés par défaut (`false`). La campagne `5m` en cours et l'intégralité des suites existantes restent bit-identiques.
- **Cohérence dimensionnelle sans suroptimisation** : les multiples retenus (`trailActivate = 1.8× ATR` soit `1R`, `tier2 = 2.7× ATR` soit `1.5R`, `boxStretch = 3.2× ATR`, `earlyExit = 1.3× ATR`) transposent directement la géométrie `5m` (`1 ATR ≈ 33 bps`) en unités invariantes d'échelle. Ils corrigent l'étranglement observé en `15m`/`1h` sans introduire de paramètres par actif.
- **Levée propre du double verrou de sizing (INV-PSP11)** : borner la confiance adimensionnelle de `breakout` et `ema-cross` dans `[0.60, 1.00]` permet à `computePaperRiskBasedAllocationBounds` (`riskBudgetEquityRatio`) de gouverner effectivement le notionnel alloué, sans modifier les contrats publics de `@dodash/strategies` ni `@dodash/allocator`.
- **Préservation de la monotonie du stop (INV-PSP4, INV-PSP12)** : `anchoredStop` restant initialisé à `carried?.stopLossPrice ?? baseStop`, une hausse ultérieure d'ATR ne peut jamais desserrer une protection déjà relevée/abaissée.
- **Garde d'adoption** : l'activation éventuelle de `atrAdaptiveMode` dans une configuration d'agent reste soumise à la porte OOS figée de `models/paper-optimization-campaign.md` (`closedTrades >= 30`, `pnl > 0`, `PF > 1.15`, `sharpeCalendar365 > 0`, `maxDrawdown <= 0.25`).
- **Orthogonalité budget de risque / permission short (`INV-PSP14`)** : découpler `riskBudgetSizing` de `allowPaperShort` dans `computePaperRiskBasedAllocationBounds` (tout en conservant `allowPaperShort` comme valeur par défaut) corrige le couplage accidentel lors des ablations long-only (`A2_1H_SPOT_NO_BRK`, `ATR_1H_SPOT_NO_BRK`, sensibilité `riskBudgetEquityRatio` en spot) sans altérer les scénarios historiques sans budget de risque explicite.


## Revue de l’amendement du 2026-12-19 — P0.4

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique subordonné à la validation humaine du [lot P0.4](paper-passive-order.review.md)).

- INV-PSP8/9 restent des calculs purs partagés. Le moment du réveil ne remplace ni T ni T+D ; pas de changement du mode historique.
- PR2–PR3 : tester notamment la mèche antérieure à une entrée, le gap favorable et la réduction partielle.
