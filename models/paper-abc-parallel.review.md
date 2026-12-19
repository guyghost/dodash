# Revue — Trois campagnes paper synchronisées et isolées (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [protocole P1.7a](paper-abc-parallel.md) après accord humain, exclusivement sur données de contrôle. Aucun lancement P1.7b.

- **Isolation.** Trois portefeuilles ne signifient pas trois processus obligatoires. Une seule base expérimentale avec clés par bras permet une transaction de lot commune, sans partage des soldes. Les états préparés doivent être jetables : annuler SQLite n’annule pas les mutations des acteurs en mémoire.
- **Causalité.** Un déclenchement simultané ne garantit pas des entrées marché identiques. La clôture, l’empreinte commune et les révisions distinctes sont vérifiées avant publication. Le refus d’un ordre dans un bras ne doit pas geler les deux autres. Un trou de données, lui, invalide la synchronisation.
- **Fidélité.** Le [banc existant](../apps/agent/scripts/paper-abc-sandbox.mjs) intercepte l’allocateur et la résolution des protections. Il sert de témoin, pas de moteur permanent. Avant d’introduire un branchement hors tests pour le filtre, faire approuver séparément l’extension du [modèle limité au banc](paper-short-entry.md). Le coordinateur avec acteurs factices et les tests de reprise peuvent être préparés indépendamment. V4 reste bloquant avant tout lancement.
- **Limites.** La durée, le transport et les seuils de sécurité opérationnels d’une campagne en continu restent à fixer avant P1.7b. Ne pas employer les prix de janvier pour cette préparation, ni installer de tâche d’exécution paper avec P1.6a. Aucun endpoint public, appel à un compte ou promotion automatique.

## Revue de l’amendement du 2026-12-19 — extension expérimentale

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve d’accord humain. Voir la [revue dédiée](paper-abc-economic.review.md).
