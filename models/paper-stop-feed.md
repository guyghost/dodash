# P2.1c — Carnets Hyperliquid et livraison des protections C

Statut : normatif (2026-12-22). Banc local borné, sans réseau.

## Constat

[La livraison](paper-stop-delivery.md) a rapproché 16 publications en rejouant uniquement les PUBLISH. Dès la première réservation, ce préfixe ne représente plus le [relais](paper-stop-cloud.md). Ne pas ignorer les divergences ni réutiliser les prix de décembre sur la position SOL synthétique. Les [48 trames publiques archivées](../docs/analysis/evidence-paper-stop-market-2026-12-21.json) constituent un témoin séparé du format et des horaires.

## Résolution pure et effets

`resolvePaperStopFeed(state,event) → state`, `paperStopFeedMachine` XState v5. Une session locale, un producteur séquentiel. Le cœur réutilise le relais P2.1a pour reconstruire les états attendus et les créneaux utiles. Le moteur, le Worker et les protocoles historiques restent inchangés.

- `idle + START` → `ready`. `PUBLISH` provient exclusivement des quatre dernières révisions validées de P2.1b. Une fois la publication confirmée, `ready + RESERVE` → `pending` uniquement au créneau utile du produit protégé. `MISS` sans tentative pour un créneau sauté. `pending + BOOK | UNAVAILABLE` → `ready` selon P2.1a. Vérifier session, révision, horloge, séquence et état complet. `STOP`, `RATE_LIMIT` ou reprise avec réservation irrésolue → `halted`, sans réessai. Contradiction → `failed`. Veto stables jusqu’à `RESET` hors session. `END` → `ended` après les quatre publications par produit, aucune lecture supplémentaire.
- Adapter le rapprochement local par injection facultative d’un préfixe vérifié de lectures par produit, intercalé entre les publications ; conserver strictement le parcours historique sans lectures. Journal local SQLite séparé, séquence liée au journal économique et au produit, événements de lecture confirmés rejouables, refus si trou, altération ou résultat incertain. Aucun acquittement fondé sur la seule révision. Après interruption entre deux lectures achevées, rouvrir les journaux et comparer au cliché complet avant de poursuivre. Une écriture de publication sans réponse reste rapprochable selon P2.1b. Une écriture de lecture incertaine ne donne jamais droit à une nouvelle requête.
- Essai sous Miniflare sur le bundle exact P2.1a : vrai calcul C synthétique de P2.1b, arrêt et reprise après observation, puis fermeture C. Injecter via `readStopSnapshot` une réponse L2 au format Hyperliquid, jamais de fetch réel. Définir sans regarder le prix de sortie une trajectoire franchissant le stop au premier créneau rapide puis rebondissant au premier créneau partagé (toujours au-delà du stop), et un témoin sans franchissement. Une réservation confirmée avant chaque lecture ; une trame commune aux deux cadences. À la publication suivante, exclure tout contact reçu à partir du règlement de sortie C de la comparaison économique.
- Bilan passif : premier contact, temps depuis publication et entre contacts observés, bid/ask, VWAP sur quantité entière, coût de profondeur et écart au stop orientés par sens. Contre le règlement FILLED de sortie C vérifié, appliquer les frais et l’écart de [P2.0t](paper-stop-bridge.md) ; comparer uniquement les paires complètes selon [P2.0u](paper-stop-comparison.md). Absence de contact, trou, profondeur insuffisante ou chronologie non comparable : indicateurs concernés `null` et motif fermé. Ne pas annoncer le délai depuis le franchissement réel, inconnu entre deux trames.

## Précision de grille (2026-12-22)

La publication à +90 s coïncide avec un créneau partagé : publier d’abord et y injecter un carnet sans contact. Le « premier créneau rapide » du franchissement est le premier réservé à FAST_5 (+95 s), puis le premier partagé suivant (+105 s). `END` clôt le banc local, pas le journal distant. Les ACK économiques conservent leur rang de publication ; la séquence RPC inclut chaque événement de lecture et doit être vérifiée séparément.

## Invariants

1. Aucun carnet à plat, sur simple intention LIMIT ou après les deux contacts. Une seule tentative par créneau utile, 60 au plus pour la position de cinq minutes, aucune réservation pour FAST_15 en supplément. Publication prioritaire à égalité. Pas de relance, d’ordre ou d’effet économique.
2. Témoin public séparé : rejouer hors ligne les trames de P2.0s à leurs horodatages originaux via le lecteur injecté et la validation existante ; rapprocher le rapport d’origine. Aucune association à C, aucun PnL. Ne pas transformer une absence en prix.
3. Aucun déploiement, accès distant, secret, nouvelle collecte, modification des portefeuilles, des validations réservées ou des preuves d’activation. Les résultats d’injection sont synthétiques, non prédictifs.

## Vérification requise

- V1 — parité acteur/cœur ; ordre, partage, aucune lecture inutile, trous, profondeur insuffisante, carnet périmé, 429, arrêt et réservation incertaine. Vérifier les signes LONG/SHORT, frais, chronologie et données manquantes.
- V2 — sur le relais local exact : seize publications par scénario, redémarrage après lecture, refus d’un préfixe altéré ou incomplet, divergence distante, absence de doublons et livre C identique à P2.1b. Non-régression du rapprochement historique et du cas d’accusé perdu.
- V3 — relecture séparée des 48 trames archivées, contrôle indépendant des prix et écarts synthétiques, régressions et compte rendu daté avec limites.
