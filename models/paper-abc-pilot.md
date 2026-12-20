# P1.9 — Raccordement des portefeuilles paper A/B/C au flux de marché

Statut : normatif (2026-12-20). Proposition d’intégration, pas d’autorisation de démarrage.

## Constat

Les trois livres et la [surveillance](paper-abc-watch.md) sont raccordés localement sur transactions de test. Le [coordinateur](paper-abc-continuous.ts) refuse explicitement `ARM` et le [journal de test](../apps/agent/test/abc-lab/journal.ts) exige `SYNTHETIC`. Aucun de ces garde-fous ne doit être retiré. La [divergence numérique](../docs/operations/paper-abc-endurance-2026-12-20.md) touche les confiances de quatre lots sur 144 lors du rejeu Node 26 contre Node 22. La surveillance n’en garantit pas la parité.

## Résolution pure et machine XState v5

`resolvePaperAbcPilot({manifest, previous, now, event, evidence}) → {state, code, effect}`. Enveloppe distincte du [pilote P1.7c](paper-abc-continuous.md), mêmes règles de calendrier, d’exécution et de reprise, sans mutation de `ABC_CONTINUOUS`. Première livraison : préparation locale hors réseau, réponses archivées ou synthétiques injectées ; deuxième livraison après accord séparé : lecture publique uniquement. Aucun déploiement automatique.

- `idle + PREPARE → checking` : valider strictement le profil `PAPER_ONLY`, les identités de code, données, versions numériques et configurations A/B/C, le calendrier UTC du 2 février au 2 mars 2027, quatre actifs, trois livres distincts, preuve de surveillance indépendante et d’arrêt privé. `MISSING_EVIDENCE → blocked` avec liste fermée `NUMERIC_PARITY | WATCH | STOP | BUDGET | MANIFEST | APPROVAL`. `RECHECK` uniquement après nouvelle preuve. Identité ou mode incompatible → `INVALID_CONFIG → failed`. Aucun appel marché pendant la préparation.
- `CHECKED → ready` ne démarre rien. `ARM` privé lié à l’empreinte exacte du manifeste, uniquement après accord explicite, contrôles C3 complets, avant le 2 février 00:00 UTC et sur stockage vierge. Sans ces conditions : `NOT_AUTHORIZED`, aucun effet. L’adaptateur de test ne possède pas cette capacité.
- `waiting + TICK` suit le protocole P1.7c : une seule clôture due, quatre lectures bornées de bougies publiques Hyperliquid avec raccord, calcul causal commun puis douze décisions ou zéro. Trois états économiques indépendants. Une seule transaction atomique. Reprendre les transitions `COMMIT_UNKNOWN`, `LAG_LIMIT`, `STOP`, `RESET` et `ended` de P1.7c, sans réutiliser ses données de test. `failed` et `halted` stables jusqu’au RESET humain après rapprochement.
- `OBSERVE` lit exclusivement les métadonnées validées par l’adaptateur de la version concernée. Intégrer la surveillance dans un processus indépendant. Aucun changement de stratégie, redémarrage ou passage d’ordre par une alerte.

## Invariants

1. A témoin, B veto des seules entrées SHORT breakout sans autre contributeur, C ajoute le suivi ATR. 40 000 USD fictifs par bras, exposition maximale 20 000 USD, perte journalière limite 1 000 USD par bras. Ne jamais additionner les capitaux pour présenter un rendement.
2. Comparer les calculs du moteur cible au même profil numérique figé, y compris les lots 4, 46, 63 et 110. Conserver la référence V1 intacte, expliquer chaque différence avant toute nouvelle référence. Pas d’arrondi ni d’exception de preuve. Pas de nouveau banc d’endurance distant requis pour ce travail local.
3. Pas de clé de trading, route d’ordre, LLM décisionnaire ou accès aux agents existants. Aucune écriture dans la démo ou les collectes de janvier. Les données synthétiques ne produisent pas une preuve d’autorisation.

## Vérification requise

- V1 — absence de preuve, manifeste altéré, mauvais calendrier, mode réel, armement tardif ou de test : zéro I/O marché et aucun livre démarré.
- V2 — rapprochement numérique, réponses publiques simulées complètes, absentes, révisées, hors ordre, doublons, trous et clôtures futures ; aucun appel réel.
- V3 — 12 décisions synchrones ou zéro, divergence légitime A/B/C, restauration, STOP pendant préparation, retard, alertes dédupliquées, fin sans liquidation. Tester l’impossibilité de relier le journal synthétique à la campagne.
