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

