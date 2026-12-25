# P2.1o — Du stop enregistré à la reprise de C sur Cloudflare

Statut : normatif (2026-12-25), sous réserve de validation humaine. Une répétition privée synthétique, sans campagne.

## Constat

[P2.1m](paper-stop-interlock-cloud.md) a enregistré la sortie 5 089 ms avant les en-têtes HTTP. [P2.1n](paper-stop-reconcile.md) a vérifié localement une seule vente et les deux reprises. L’image distante actuelle s’arrête à 13. Vérifier que la sortie effectivement persistée, et non une projection reconstruite à la place du journal, conditionne le règlement puis le cycle 14 sur un nouveau processus.

## Résolution pure et effets

`resolveReconciliationTrial(state, event)` et `paperStopReconciliationTrialMachine` XState v5 orchestrent le banc. Réutiliser les décisions de reprise, d’interverrouillage et de comptabilité existantes ; aucun calcul économique dans workerd. Les événements portent les preuves vérifiées, les refus sont des codes fermés. Journal SQLite synchrone, relecture intégrale et `storage.sync()` avant effet externe. Horloge murale distincte du temps de marché simulé.

1. `idle + RESERVE_12 → running12` : mode dédié, objet neuf `P2.1o-v1`, une minute UTC T le 25 ou 26 décembre 2026, date exacte liée à la configuration, sans élargir les modes antérieurs. Cron admis seulement dans [T,T+60 s[. Calculer et sauvegarder le témoin 12 avec position SOL protégée, détruire le processus. `STOPPED_12 → waiting13` après preuve de sauvegarde et arrêt confirmé. Programmer une alarme à arrêt +120 s.
2. `waiting13 + RESERVE_13 → running13` : première livraison seulement, heure programmée exacte et réception dans [échéance, échéance+60 s[, aucun retry. Reprendre 12 depuis SQLite. Refaire P2.1m : deux projections, injection à +250 ms, synchronisation strictement avant les en-têtes, sauvegarde 13 témoin. `AUTHORIZE_SETTLEMENT → settling` seulement si `MATCH` et relecture conforme des projections et de la sortie unique. Sinon aucune vente, même si C est conforme.
3. Seul le processus 13 peut accepter **un** POST de règlement après son calcul réussi, lié au même démarrage. Lui transmettre la sortie relue ; vérifier son identité complète contre la projection attendue et utiliser cette sortie pour la vente paper à 165, commission 6 pb. Produire les deux événements `RECONCILE` et instantanés P2.1n à partir des 12/13 validés. `SETTLED → saved13` après validation des deux branches : une transaction écrit les preuves, une écriture comptable unique liée à l’entrée SOL et les livres 13 séparés. Pas de cumul avec le témoin. Synchroniser, détruire, exiger aussi la reprise P2.1k conforme. `STOPPED_13 → waiting14` ; seconde alarme à arrêt +120 s.
4. `waiting14 + RESERVE_14 → running14` : mêmes gardes d’alarme, relecture du journal, des livres, des preuves et de l’écriture. Troisième processus distinct, POST 14 unique avec les deux instantanés 13 relus, sans recalcul des bougies précédentes. Calculer la même bougie plate que P2.1n dans les deux branches. `SAVE_14 → saved14` après les deux décisions `RESUME` et sauvegarde atomique. `STOPPED_14 → ended` après synchronisation et destruction confirmée. Verdict `MATCH` uniquement à ce stade.
5. Toute erreur d’intégrité, effet incertain ou délai dépassé bloque la suite (`FAIL → failed`, `HALT → halted`). Une réservation inachevée n’autorise jamais une réémission. Livraison parasite ou doublon : refus sans effet. États terminaux stables ; aucun RESET sur cet objet. Destruction de sécurité même en erreur. Un journal incomplet ne vaut jamais succès.

## Invariants

1. Trois processus Linux Node 22 distincts au maximum, quatre POST au maximum, aucun renvoi ; seuls les GET de santé peuvent être répétés. Réponses bornées à 2 Mio, requêtes à 1 Mio. Empreintes complètes 12, 13 et 14 de chaque branche identiques aux [références locales](../docs/operations/evidence-paper-stop-reconcile-2026-12-25.json). Un seul débit de sortie, temps +30 ms préservé, quatre poches synchrones et réservations ETH/XRP identiques. Aucun assouplissement du chemin standard.
2. Nouvelle image privée épinglée, même application `dodash-paper-stop-container`, capacité inchangée (une instance maximum), moins de cinq minutes par démarrage, Internet conteneur et SSH désactivés. Ni URL, ni accès marché, ni ordre externe, ni pilote ou trading continu. Protéger les cinq objets précédents. Pas de données brutes dans les traces.
3. Après autorisation et vérifications locales : un seul créneau avec au moins 20 minutes de propagation après déploiement. Limite absolue T+25 min, aucune nouvelle admission après expiration. Retirer Cron et admissions à terminaison ou expiration, rétablir l’image dormante précédente même en échec, vérifier instances et absence d’URL. Pas de réarmement.

## Vérification requise

- V1 — modèle, acteur, transitions, bornes des horloges, doublons, erreurs d’identité, absence de chevauchement, ordre et refus après échec.
- V2 — serveur Linux isolé et Worker local : chaîne complète, authentification des instantanés, refus de règlement précoce ou répété, corruption, panne de synchronisation, rollback, alarmes et arrêt ; simulation workerd et vérification des configurations active et dormante. Régressions des anciens chemins.
- V3 — si autorisé, un essai privé, deux exports stabilisés, rejeu indépendant, rapprochement des montants et des empreintes P2.1n, chronologie, vérification des cinq témoins et de la fermeture. Rapport français même en cas d’échec. Aucune conclusion de rentabilité ou de fonctionnement permanent.
