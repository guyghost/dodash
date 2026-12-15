# Revue — Campagne comparative d’optimisation du paper trading (2026-12-15)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**.

- **Périmètre lecture seule** : l’étude n’altère ni les machines XState de
  production, ni `apps/agent`, ni les déploiements Cloudflare. Elle réutilise
  exclusivement les fonctions pures du dépôt (`replayBacktest`,
  `prepareBacktestIndicators`, `planTargetExposure`, `targetExposureRiskGate`,
  `checkRisk`, `executePaperOrder`, `projectSharpe`).
- **Parité d’exécution** : la simulation intraday impose
  `passiveExecution: "NEXT_PRIMARY_CLOSE"` afin d’éliminer le biais optimiste
  des limites non traversées, aligne `leaderIndicatorsByStart` sur `BTC-USD`
  au même `start`, et applique les paramètres exacts de `btc-usd--multi`
  (indicateurs Wilder / EMA 9-21, calibration `POWER_QUARTER` hors `rsi-reversion`,
  frais `6/1` bps et slippage `2` bps).
- **Contrôle du surapprentissage** : le jeu de variantes (9 en Bras A, 3 en Bras B)
  et la grille de sizing (`4` ratios) sont entièrement figés avant exécution. Les
  horizons `15m` et `1h` sont évalués sur une partition OOS chronologique
  stricte (`40 %` finaux) après warmup sans mélange des portefeuilles IS et OOS.
- **Comparabilité inter-horizons** : les comparaisons de ratio de Sharpe entre
  `5m`, `15m`, `1h` et `1d` utilisent `projectSharpe` en convention
  `CALENDAR_365` avec publication du nombre d’observations (`INV-SA2`,
  `INV-SA5`), tout en conservant `metrics.sharpe` (`LEGACY_252`) inchangé.
- **Porte de promotion stricte** : toute hausse de `riskBudgetEquityRatio` exige
  en OOS au moins `30` trades clôturés, `pnl > 0`, `profitFactor > 1.15`,
  `sharpeCalendar365 > 0` et `maxDrawdown <= 0.25`.
- **Limites acceptées** :
  - L’historique `5m` Hyperliquid est limité aux `5 000` dernières bougies
    (`~17` jours), ce qui sert de base de contrôle récente mais ne permet pas un
    découpage IS/OOS long sur `5m`.
  - En mode `NEXT_PRIMARY_CLOSE`, `replayBacktest` simule chaque produit dans
    son créneau indépendant de `10 000 $` (le plafond consolidé de `40 000 $`
    ne contraint jamais quand chaque poche respecte `maxPositionNotional: 10 000 $`,
    ce qui est le cas ici).
  - La collecte Hyperliquid reflète des bougies OHLCV perp publiques sans
    carnet L2 historique.
