# P2.1r — Reprise contrôlée de C et deux passages à minuit UTC

Statut : normatif (2026-12-25), sous réserve de validation humaine. Banc local synthétique Node 22.

## Constat

[P2.1q](../docs/operations/paper-stop-settlement-2026-12-25.md) termine à la révision 16 le 23 décembre 2026 à 12:20 UTC. La branche double vaut 39 981,704622289944 USD. `xrp` et `shallow` ont le même instantané mais seule `xrp` est terminée normalement. Les sorties +30/+40 ms dépassent la garde ordinaire `closeAt + 1` ; l’exception SOL de P2.1n ne convient pas. Aucune limite ne reste active à 16. Le moteur ABC roule déjà les quatre poches avant la première admission du jour selon [P0.6d](paper-replay-daily-risk.md).

## Résolution pure et effets

`resolveStopRollover(state, event) → StopRolloverState`, orchestré par `paperStopRolloverMachine` (XState v5). Décisions et codes fermés dans le modèle ; la coquille lit les journaux, calcule les indicateurs, appelle le moteur C et écrit un journal local distinct. Aucune horloge murale, aucun LLM.

1. `idle + SOURCE_VERIFIED → ready | halted | failed`. Ouvrir la source existante sans création ni modification, vérifier les cinq lots P2.1q, leurs preuves, identités, sorties, soldes et risque. Lier la branche choisie à la décision et aux octets complets. `shallow → halted` sans calcul, même si sa photographie correspond à `xrp`. Données absentes, substituées ou incohérentes → `INVALID_SOURCE`. Une simple empreinte de livre ne donne pas droit à reprise.
2. `ready + STEP_REQUESTED → advancing`. Réserver une seule révision suivante, grille continue de 300 000 ms, quatre produits synchronisés. Tester les quatre branches autorisées jusqu’à 17. Témoin par voie standard. Pour les ventes seulement, autorisation isolée liée au lot terminé, au livre 16 authentifié et à la seule bougie plate 17, une utilisation par poche vendue. Préserver les millisecondes exactes, vérifier quantité nulle, absence de protection, d’ordre et d’entrée après vente. Les autres poches restent soumises aux gardes normales. Dès 18, voie standard exclusivement. Pas de modification de la garde générale ni d’élargissement du cas SOL.
3. `advancing + STEP_VERIFIED → saving` si parent, temps, quatre poches, expositions, opérations et fenêtres sont cohérents, sinon `INVALID_STEP` ou `INVALID_WINDOW`. Conserver frais, réalisé, cash, positions, protections et limites sauf opération native justifiée. Prolonger la branche double sur grille synthétique plate jusqu’au 25 décembre à 00:05 UTC inclus (révision 445, 429 pas après 16). Aucun saut de temps, aucune suppression de décision native. À chaque minuit (156 et 444), ouvrir toutes les fenêtres avec l’équité marquée précédente avant règlement ; évaluer puis publier selon `OPEN / BEFORE_RISK / PUBLISH`. Le PnL journalier repart à zéro à l’ouverture, pas nécessairement après frais ou mouvement du prix. Ne réinitialiser ni les seuils ni le capital.
4. `saving + SAVED → ready | ended`. Transaction SQLite par pas, branche, révision, empreinte du parent, opérations et données de reprise liées. `RESTORE` depuis un journal vérifié restitue le dernier pas complet, jamais une écriture partielle. Rejeu strictement identique sans effet ; conflit, trou ou altération → `INVALID_JOURNAL`. Rejouer dans des processus distincts avant et après minuit et comparer au parcours direct. `FAIL → failed`, `HALT → halted` ; terminaux stables, `RESET` uniquement par nouvel essai isolé.
5. Variantes locales séparées : sauvegarder avant minuit une position protégée dont la marque varie et une limite en attente sur une autre poche ; restaurer identités et réservation avant l’échéance. Vérifier séparément exécution et expiration au premier pas du jour via les contrats existants [ordre passif](paper-passive-order.md) et [risque](daily-risk.md). Un parent ambigu bloque la reprise de cette variante. Ne pas injecter ces parents dans les preuves P2.1q. Tester le seuil de perte atteint avant minuit et l’évaluation du lendemain, sans ordre réel.

## Invariants

1. Un lot bloqué ne produit ni pas ni autorisation ; aucun droit transférable entre deux branches de même solde.
2. Une seule écriture par révision, aucun double fill, débit, transfert de capital ou retour d’une position vendue sans nouvelle opération.
3. Une seule ouverture par jour et par poche au dernier mark accepté, jamais au coût moyen. Aucun capital fictif réattribué. Exposition réservée comptée une seule fois.
4. Aucun changement de stratégie, pilote distant, déploiement, marché réel, réseau de trading ou campagne continue.

## Vérification requise

- V1 — modèle et acteur : quatre admissions, refus `shallow`, substitution, trous, doublons, transitions hors ordre, terminaux et fenêtres UTC invalides.
- V2 — moteur : garde standard intacte, refus d’un livre/temps/produit modifié, exception non réutilisable, continuité des positions restantes et reprise par voie ordinaire. Cas séparés marque variable, limite exécutée, expirée, ambiguë, seuil journalier et frais à minuit.
- V3 — deux minuits sans trou, comparaison directe et après redémarrage, intégrité des sources, interruption et corruption SQLite, calcul indépendant des bases et soldes à 10⁻⁹ USD, rapport et suite globale. Si le moteur ne peut franchir un pas sans changer son contrat, rapporter le blocage, sans fabriquer de résultat.
