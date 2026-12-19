# Revue — Parité d’exécution et résultats par déploiement paper (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique ; décision humaine requise avant le code).

- **Pureté et effets.** Les deux projections ne dépendent que des preuves fournies et de la date de coupe. L’adaptateur de fichiers reste hors de `models/`. Pas de requête authentifiée, de nouvel événement de trading ou de changement de campagne.
- **EA1–EA2.** `executePaperOrder` applique un prix et des coûts, sans observer une bougie future. Ajouter cette attente au broker partagé modifierait aussi P7 et les rejeux historiques. Le diagnostic réutilise `resolvePassiveOrder` ; il ne valide pas la parité intégrale du runtime. Les événements `LIMIT_ACCEPTED` et les réservations exigent toujours la revue d’activation de [paper-passive-order](paper-passive-order.review.md).
- **EA3.** Le stockage paper conserve le réalisé uniquement pour une réduction. Le broker inclut les frais d’ouverture dans le prix moyen, y compris en short. Les frais sont informatifs, non soustraits de nouveau. Un trade SOL ouvert le 18 à 23:35 UTC et fermé le 19 à 00:35 illustre pourquoi le réalisé et le résultat du jour doivent rester distincts.
- **EA4.** Les 50 lignes publiques consultées ne contiennent ni version par cycle ni preuve complète d’intention. Le rapport doit accepter une couverture de 0 % et ne jamais dater un déploiement à partir du SHA courant. Les archives historiques servent à tester ce qui est prouvé, les autres cas à des tests synthétiques explicitement identifiés.
- **Limite acceptée.** Aucun changement de `dashboard-pnl-history`, `daily-risk`, `paper-book-durability` ou `trading-cycle.machine`. Si les exports ne suffisent pas, l’ajout de provenance au journal et l’activation des limites différées feront chacun l’objet d’une décision distincte. V1–V5 sont requis avant de conclure le lot local.

## Revue de l’amendement du 2026-12-19 — P0.4

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique subordonné à la validation humaine du [lot P0.4](paper-passive-order.review.md)).

- EA1–EA4 : le rapport ne doit plus filtrer toutes les intentions sans fill ; seules les confirmations terminales alimentent les montants.
- PR5 : tester les bornes UTC et les annulations de contrôle hors comparaison, sans changer la référence historique. La parité séquentielle reste du ressort de P0.5.
