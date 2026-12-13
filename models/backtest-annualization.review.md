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
