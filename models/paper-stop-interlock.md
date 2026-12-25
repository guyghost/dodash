# P2.1l — Priorité de la clôture paper sur un calcul en vol

Statut : normatif (2026-12-25), sous réserve de validation humaine. Banc local isolé, sans réseau.

## Constat

[P2.1k3](../docs/operations/paper-stop-restore-alarm-2026-12-24.md) : 6 398 ms entre réveil et sauvegarde. Les deux lectures de protection ne couvrent pas cet intervalle. [P2.0w](paper-stop-continuity.md) détecte le contact mais ne clôture rien. C reste témoin ; FAST_5 et FAST_15 restent passifs. Tester une projection paper séparée, sans toucher à la comptabilité de C.

## Résolution pure et effets

`resolveStopInterlock(state,event)` et `paperStopInterlockMachine` XState v5, un acteur par essai et position. La coquille injecte événements et UTC ms entiers sûrs, monotones ; aucun I/O dans le modèle. Le relais existant juge seul le carnet. Temps synthétiques de publication alignés avec la fixture, distincts des mesures murales.

- `idle + PUBLISH` → `watching` : position protégée validée par le relais (produit, sens, entrée, quantité, stop), révision et génération initiale. `BEGIN` → `computing` : mémoriser le jeton du calcul (révision et génération). Pas de deuxième calcul. Conserver la protection publiée tant que le calcul ne l’a pas remplacée.
- `watching | computing + BOOK | MISS` : créneau suivant de 5 s du relais, identité de publication obligatoire. Aucun rattrapage. Réponse d’une ancienne génération écartée. Trou compté, jamais converti en absence de contact. Premier contact à 5 s avec profondeur complète → `closed` : une sortie paper fictive pour toute la quantité au VWAP observé, sans ajouter de glissement, position projetée à plat, génération avancée. Ni ordre ni PnL. Profondeur insuffisante → `halted`, conserver position et contact sans inventer de prix ; anomalie de séquence, horloge ou relais invalide → `failed`.
- `computing + RESULT` : vérifier le jeton, la révision suivante et la publication par le relais. À plat → `flat`, sinon → `watching` avec protection renouvelée. Avancer la génération. Seul un résultat courant peut être publié. Clôture déjà persistée → résultat périmé, y compris si C confirme à plat ; aucun second effet. Sérialiser dans l’ordre des transactions ; à égalité pour un créneau non consommé, publication d’abord comme P2.1h. `HALT` → `halted`. `closed`, `flat`, `failed`, `halted` stables ; `RESET` explicite uniquement par nouvel essai isolé, jamais par rejeu d’un événement.
- SQLite local : transaction synchrone unique par transition, relire la tête durable, comparer la version attendue, persister événement et nouvel état avec la sortie éventuelle (unicité essai + identité de position). Doublon identique sans effet, conflit refusé. Après rollback ou remplacement d’acteur, reconstruire par rejeu vérifié, aucune réémission. Journal corrompu → refus fermé. Codes de décision fermés, aucune décision par texte libre.

## Invariants

1. Une seule sortie simulée par position ; impossible de ressusciter une position clôturée, même après redémarrage. Refuser toute la publication périmée, aucune fusion avec un livre C obsolète.
2. Le témoin C et ses instantanés ne sont jamais réécrits. Pas de changement du pilote, des observateurs passifs, du Worker distant ni des campagnes. Aucune collecte, clé, programmation, transaction réelle ou conclusion financière.
3. Un contact n’est pas une exécution réelle. Une projection clôturée ne constitue pas un livre comptable réconcilié. Limiter le banc à deux publications et une position, sans réouverture.

## Vérification requise

- V1 — modèle et acteur : LONG/SHORT, égalité, profondeur, trous, renouvellement, révocation, résultat ancien qui maintiendrait une position, doublons, erreurs et terminaux.
- V2 — SQLite : compétition de deux lecteurs, clôture pendant et avant calcul, réponse après renouvellement, rollback, corruption, rejeu après remplacement et sortie unique.
- V3 — banc reproductible local : instantané SOL 12 réel de la fixture P2.1k, calcul 13 dans un processus distinct, carnet synthétique injecté pendant la réservation, barrière explicite si nécessaire. Mesurer séparément début et fin du calcul, contact et livraison ; ne pas assimiler un résultat retenu à une preuve de chevauchement CPU. Comparer au témoin sans franchissement, contrôler les deux empreintes et le journal indépendamment. Rapport français et régression globale. Un essai Cloudflare nécessitera une revue distincte.
