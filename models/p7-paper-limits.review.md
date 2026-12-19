# Revue — Limites P7 synchronisées en rejeu paper (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [comparatif](p7-paper-limits.md), sous réserve d’accord humain. Pas d’activation.

- **Pureté et chronologie.** Les quatre variations de la même clôture sont connues avant le premier achat. Une somme de valeurs publiées successivement par la [machine portefeuille](multi-product-portfolio.machine.ts) n’offre pas cette garantie. Bloquer les augmentations sur données incomplètes, sans inventer de prix pour une réduction.
- **Sécurité.** Les plafonds relatifs doublent les contrôles de solvabilité sans interdire mécaniquement le réinvestissement. Le seuil consolidé reprend le montant nominal d’une poche pour tester un scénario plus prudent. C’est un seuil de refus, pas une garantie de perte maximale ; sa sévérité relative varie avec le capital. Ne pas en déduire une valeur optimale.
- **Périmètre.** Le [rejeu B2](../packages/backtest/scripts/paper-optimization-campaign.ts) sert de témoin, pas de preuve de parité runtime. La [validation](../apps/agent/src/configuration.ts) et le [shadow](p7-shadow-runner.ts) partagent une constante de neutralisation : ne pas l’abaisser globalement. Le profil historique à deux actifs, perp et les trois autres stratégies restent inchangés.
- **Limites.** Les huit achats observés ne prédisent pas le nombre de refus : après la première bifurcation, positions et coûts diffèrent. V1–V3 exigent des livres séparés et des cas synthétiques, les données historiques seules ne couvrant pas les pannes et égalités.
