# Revue technique de l’annualisation du Sharpe

13 décembre 2026 · [Proposition](backtest-annualization.md) en attente de validation.

Modifier directement `metrics.sharpe` changerait le résultat des comparaisons
figées de [funding-edge](funding-edge-campaign.md) et la valeur documentaire
des campagnes [core-satellite](core-satellite-mix.review.md). Les scripts de
calibration, de validation et de comparaison des seuils calculent également
leurs segments avec √252. La valeur v2 et ces scripts doivent rester reproductibles.

La convention calendaire proposée peut coexister dans une nouvelle version
du rapport. Elle utilise la cadence primaire et rejette les observations
irrégulières. L’annualisation suppose des rendements dont les corrélations
temporelles sont négligeables. Publier le nombre d’observations aide à
interpréter un ratio calculé sur une courte période.

Avant implémentation, valider la convention et les codes d’indisponibilité,
puis amender [le manifeste](backtest-run.md) et [l’évaluation](backtest-diagnostics.md).
Le lecteur v2 actuel exige un Sharpe fini et ne peut recevoir ces codes.
Aucun seuil, scénario ou rapport historique n’est modifié par cette revue.

## Revue d’adoption normative — 2026-12-15

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**.

- Les deux conditions posées le 13 décembre 2026 sont levées : l’amendement
  normatif complète [backtest-annualization.md](backtest-annualization.md) et
  amende [backtest-run.md](backtest-run.md) ainsi que
  [backtest-diagnostics.md](backtest-diagnostics.md).
- `calculateMetrics` (`LEGACY_252`) et `evaluateV2` ne sont pas modifiés : tous
  les artefacts v2 et seuils historiques (`funding-edge`, `core-satellite`)
  restent bit-identiques (INV-SA1).
- `projectSharpe` et `compareSharpeProjections` sont purement fonctionnels, sans
  I/O ni horloge, et échouent de manière fermée sur toute anomalie de série ou
  comparaison entre conventions distinctes (INV-SA3, INV-SA5).
- Limite acceptée : l’annualisation suppose des rendements faiblement corrélés ;
  la publication conjointe de `observations` reste obligatoire pour interpréter
  les fenêtres courtes (ex. 5 m sur quelques semaines).
- Impact sur les modèles voisins : aucun changement aux transitions
  d’exécution ou au mode live/paper runtime.
