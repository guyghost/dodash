# Revue — Validation prospective du retrait de breakout en 5 minutes (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (revue technique du [protocole](paper-breakout-holdout.md), validation humaine requise avant implémentation).

- **Pureté.** Les horodatages, preuves et métriques alimentent une décision descriptive sans accès réseau ni écriture dans le cœur. Aucun nouveau cycle de trading.
- **Indépendance.** Les deux bras et la fenêtre sont fixés avant la première décision. Les 200 bougies antérieures n’entraînent aucun ordre. Ne pas réutiliser le découpage 15 minutes ou 1 heure pour conclure sur le 5 minutes.
- **Effets.** Le collecteur historique et le chargeur de parité ont une archive dédiée. Ne pas écraser leurs fichiers, contourner leurs empreintes ni associer les versions P0 aux nouvelles données. Prévoir une capture séparée avec validation stricte. Aucune tâche de collecte n’est activée par cette revue.
- **Limites.** 16 jours ne couvrent pas tous les régimes. Un résultat favorable justifie une étude supplémentaire, pas un changement automatique. Une absence de données ou une fin ouverte ne doit pas conduire à changer la fenêtre. Les règles de valorisation de fin et les tests V1–V4 sont nécessaires avant l’analyse.

## Revue de l’amendement du 2026-12-19 — P1.6a

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve d’accord humain. La [revue de planification](paper-holdout-schedule.review.md) limite l’exception à la capture après clôture et à la vérification de son intégrité. Conserver les commandes manuelles et leurs tests. Ni la comparaison ni le lancement d’une campagne ne deviennent automatiques.

## Revue de l’amendement du 2026-12-28 — P2.1z10

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine de la [journée anticipée](paper-stop-autonomous-early.review.md). La coïncidence des prix doit être acceptée en connaissance de cause. Vérifier l’absence de troisième bras, d’accès à la capture ou de signal économique visible avant le gel. Aucun déplacement de la collecte.
