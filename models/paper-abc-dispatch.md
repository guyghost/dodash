# P1.9e — Préparer les réveils et la consultation privée du pilote de janvier

Statut : normatif (2026-12-20). Préparation locale, aucun armement.

## Constat

Le [pilote de sept jours](paper-abc-experiment.md) ne sait lire que des réponses synchrones. Le [lecteur public ponctuel](../apps/agent/scripts/abc-pilot-public.mjs) choisit la dernière clôture et ne peut pas reprendre le curseur. Les rapports sont calculés en test mais la base temporaire disparaît. Les [six preuves de février](paper-abc-activation.md) ne sont pas transférables. La grille de janvier représente nominalement 8 064 POST et 16 924 lignes, raccords compris, sans reprise. Ce n’est ni une mesure de coût ni une limite globale de tentatives.

## Résolution pure et effets

- `resolvePaperAbcDispatch({manifest,now,control})` calcule l’échéance absolue et le prochain effet à partir du curseur validé, sans timer ni I/O. `PREPARE` hors ligne fournit l’identité exacte du candidat, l’intervalle, les volumes et un diagnostic des six contrôles spécifiques (manifeste exécutable, parité V1 exacte, veille indépendante, STOP durable, budget de 2 016 lots, approbation). En l’absence de vérificateur privé : `MISSING_EVIDENCE → blocked`, jamais `ready` ; à partir du 23 janvier 00:00 UTC `EXPIRED`, manifeste/heure invalides `INVALID_CONFIG`. Aucun reçu fourni par CLI, aucun ordre, aucune installation. `ARM → NOT_AUTHORIZED`.
- Étendre la machine XState v5 de P1.9d sans seconde boucle de trading. `TICK → recovering` puis `WAIT` avant clôture + 60 s, `FETCH_DUE → fetching` pour un seul curseur, `LAG_LIMIT → halted` dès +15 min. Ne pas avancer le curseur sur un réveil manqué. `fetching` invoque une source asynchrone annulable ; conserver les réponses synchrones de test. `BUSY` sans deuxième collecte. `STOP` annule la lecture, écrit le veto durable, ignore toute résolution tardive. Erreur transport ou délai de 30 s → `SOURCE_UNAVAILABLE`, aucune relance implicite. Recontrôler l’heure à la sortie, après calcul et en transaction. Grille invalide → `INVALID_GRID → halted`. Conserver les transitions d’échec, `RESET` humain après rapprochement, `ended` terminal et les refus d’armement du [contrôleur](paper-abc-experiment.machine.ts).
- Adaptateur privé de préparation : réutiliser le transport borné du lecteur ponctuel, mais construire les corps avec `experimentRequests(cursor)` exclusivement. POST publics séquentiels BTC/ETH/SOL/XRP à `https://api.hyperliquid.xyz/info`, aucune redirection ni clé, 256 Kio par réponse en flux et 30 s partagées. Transport injecté obligatoire pour janvier, aucune valeur par défaut réseau. Aucun déclencheur permanent. L’échéance suivante vient du curseur après écriture ; une erreur de source ne déclenche pas de boucle de rattrapage.
- `REPORT_REQUESTED(day)` lit un fichier SQLite de répétition explicitement désigné, existant, en lecture seule. Refus des autres schémas et identités, aucune création. Utiliser [la projection existante](../apps/agent/test/abc-experiment/report.ts) : `REPORT_READY` seulement au préfixe complet, `INCOMPLETE` sinon, `INVALID` si divergence. Sortie JSON étiquetée simulation, sans traces, chemins, secrets ni publication. Produire sur demande une base de démonstration locale avec scénario synthétique, création exclusive sans écrasement, contrôlée par les mêmes réveils. Aucune modification de la démo publique.

## Invariants

1. Aucune requête réelle de janvier, aucun réseau pendant les tests, aucun changement des campagnes existantes, aucun déploiement. Les données synthétiques ne prouvent ni rentabilité ni compatibilité de la cible.
2. Douze décisions ou zéro par clôture ; pas de lecture trop tôt, après STOP ou à la fin. Aucun décalage des dates ni usage de l’horloge du dernier cours. Le calendrier et les règles financières restent figés.
3. Un rapport est une lecture sans rétroaction. Ni la réussite des tests, ni un fichier, ni le diagnostic opérateur ne débloquent le marché.

## Vérification requise

- V1 — Contrôler les 2 016 échéances, les volumes, le premier et le dernier réveil, les bornes +60 s et +15 min, les refus de préparation et d’armement.
- V2 — Transport factice : vérifier URL, corps, ordre, limite cumulée par réponse, délai commun, erreurs HTTP et interruption, absence de relance. Rejouer le lecteur ponctuel sans réseau.
- V3 — SQLite et machine : attente, concurrence, STOP en lecture, réponse tardive, indisponibilité, retard, reprise, validation du raccord et absence d’écriture partielle. Rejouer la semaine et les contrôles antérieurs.
- V4 — Exécuter les commandes locales ; vérifier refus d’écrasement, base inexistante ou étrangère, jour invalide, lecture incomplète et rapports de J1 et J7 identiques à la projection de référence, base inchangée.
