# P2.0z — Préparation de sept jours C / FAST_5 / FAST_15

Statut : normatif (2026-12-22). Préparation et répétition opérationnelle locales uniquement. Aucun armement.

## Constat

Le [test concurrent](paper-stop-concurrency.md) couvre 105 secondes sans réseau. Les [réservations de janvier](paper-abc-experiment.md) et le [pilote de février](paper-abc-continuous.md) interdisent de réutiliser leurs périodes. La [compatibilité de diagnostic](../docs/operations/paper-abc-activation-2026-12-20.md) ne prouve pas la parité du moteur cible. Les preuves d’un autre run ne se transfèrent pas.

## Manifeste et préparation

`STOP_CAMPAIGN` : `STOP-C-20270303-v1`, `PAPER_ONLY`, quatre poches de 10 000 USD, BTC/ETH/SOL/XRP-USD, bras C et paramètres communs figés de P1.7c, aucune variante autorisée à négocier. FAST_5 et FAST_15 sont deux observations des mêmes carnets, pas deux portefeuilles. Grille UTC : échauffement 200 bougies dès le 2 mars 2027 à 07:20, débuts de décision du 3 mars 00:00 inclus au 10 mars 00:00 exclu. Vérifier la disjonction, échauffements compris, avec breakout, ABC holdout, ABC_EXPERIMENT et ABC_CONTINUOUS. Aucun décalage. 2 016 clôtures dès 00:05, réveil à clôture +60 s, dernier réveil le 10 à 00:01. Fin des observations L2 au 10 à 00:00, règlement du dernier lot sans liquidation forcée.

`preparePaperStopCampaign(now)` → `blocked/MISSING_EVIDENCE`, `EXPIRED` dès le début, `INVALID_CONFIG` sur horloge invalide. Afficher empreinte du candidat, calendrier, volumes, six preuves absentes propres au run : artefact/manifeste, parité numérique exacte V1 sur cible, veille indépendante, STOP durable, budget et approbation. Jamais de `ready` ni d’accès aux preuves privées. Rejouer hors ligne le diagnostic V1 standard et compatibilité, sans en déduire d’autorisation.

## Répétition pure et machine XState v5

`resolvePaperStopCampaign(state,event)` → état et code fermé. L’acteur orchestre le journal de simulation uniquement. Identité locale `LOCAL-STOP-C-20270303-v1`, horloge injectée. `idle + SIMULATE` avant le début → `waiting`. `ARM` toujours `NOT_AUTHORIZED`, aucune I/O. `TICK` avant l’échéance → attente, à échéance → `pending` après réservation de quatre requêtes ; retard ≥ 15 min depuis l’échéance → `halted`. Un seul lot en vol. `COMMIT` uniquement pour cette révision et publication monotone après réservation, avant échéance +15 min : quatre décisions simulées ou zéro ; valider les compteurs d’observation puis avancer d’un seul lot. `ended` après le 2 016e lot, sans échéance supplémentaire. `STOP` prioritaire en attente ou en vol → `halted` durable. HTTP 429 simulé ou perte d’une tentative réservée → arrêt sans relance, aucun remboursement. Horloge régressive, incohérence d’identité, compteur, budget ou ordre → `failed`. `failed` et `halted` stables jusqu’à `RESET` explicite qui ne libère jamais le journal utilisé ; `ended` terminal. Reprise seulement depuis un préfixe validé, jamais de reprise après STOP, jamais de bougie sautée ni de carnet L2 inventé.

## Budget et journal

1. 8 064 POST bougies au maximum (4 × 2 016, 201 lignes puis 2 par produit soit 16 924 lignes). Plafond indépendant de 483 840 lectures L2 (60 × 4 × 2 016), un seul carnet par actif et créneau de 5 s, sous-échantillon strict de 15 s. Maximum 240 par lot, 48 par minute nominale sur grille, zéro à plat. Tout échec consomme sa tentative. Aucune relance. Bornes de dimensionnement, pas une autorisation du débit partagé ni un coût constaté.
2. Répétition de capacité, pas un backtest : compteurs par lot de créneaux éligibles, tentatives, réponses valides et sous-échantillon lent, sans prix ni PnL. Injecter une séquence déterministe comprenant des lots à plat, une interruption et des absences ; vérifier que le témoin lent est un sous-ensemble des créneaux rapides. Vérification des maxima par tests. Les compteurs L2 sont simulés par lot, pas une réservation de réseau utilisable en production.
3. Journal SQLite local séparé : création exclusive sans écrasement, identité et manifeste figés, événements ordonnés et contrôlés, empreintes chaînées, transaction et vérification du curseur avant écriture. Réouverture après interruption à un lot validé ; si réservation en vol non résolue, arrêt durable sans deuxième tentative. STOP persistant interdit les commits tardifs. Lecteur `report` en lecture seule sur fichier existant, refus des bases absentes, étrangères, tronquées ou altérées. CLI `prepare`, `simulate <nouveau.sqlite>`, `report <existant.sqlite>` ; pas de mode marché. Rapports cumulatifs et sept bilans journaliers de couverture, taux `null` si dénominateur nul, séparation des créneaux manquants et requêtes échouées.

## Critères pour la future collecte, non implémentée ici

Avant toute activation : prouver le raccordement durable du livre C, des publications et des observations, journaliser chaque tentative avant émission, contrôler l’IP partagée et la veille indépendante, prouver STOP et reprise sur cible. Rapporter net marqué après frais, drawdown, taux de réussite et profit factor des clôtures, positions ouvertes séparées, couverture par cadence, coûts, latence et exclusions. Comparer les écarts de sortie après frais sur les seules paires complètes selon [P2.0u](paper-stop-comparison.md) ; aucun gain imputé aux trous, contacts postérieurs au règlement C exclus. Pas de promotion automatique, sept jours ne garantissent pas un échantillon suffisant.

## Vérification requise

- V1 — bornes et disjonction, tous les réveils, budgets, attente, retard, erreurs, refus d’armement et stabilité des états ; parité cœur/acteur.
- V2 — SQLite : réservation, reprise, conflit, STOP en vol, 429, corruption et commande en lecture seule, répétition complète et rapprochement des sept jours sans réseau.
- V3 — diagnostic numérique distinct, état bloqué, vérification indépendante des volumes, empreintes et rapports. Aucune modification du pilote, des collectes, des stratégies ou de la cible distante.
