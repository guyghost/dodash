# P2.0s — Sonde locale des carnets publics Hyperliquid

Statut : normatif (2026-12-21). Une minute de diagnostic, sans position réelle.

## Constat

[P2.0r](paper-stop-observer.md) vérifie le premier contact sur des carnets synthétiques. Mesurer séparément la qualité du transport et la profondeur publique. Pas de reconstitution d'un carnet passé ni de comparaison financière avec une sortie C absente.

## Résolution pure et effets

- `resolvePaperStopMarket` : valider et normaliser un instantané pour BTC, ETH, SOL ou XRP, `[bids,asks]` de 1 à 20 niveaux par côté, px/sz décimaux stricts positifs, n entier sûr positif, produit exact, temps Unix ms sûr, `isP7DepthBook`, bid < ask. Vérifier horloges, âge et délai depuis le créneau ≤ 2 s, publication strictement croissante par actif. Codes fermés, aucun prix utilisable en cas de rejet. Calculer spread en pb du milieu, et VWAP SELL/BUY via `consumeP7Depth` pour la quantité entière demandée, sans inventer la profondeur. Pas d'arrondi contractuel, liquidité indicative seulement.
- Banc local, commande explicite `--public-once` seule à autoriser le réseau. `START` → plan figé de 12 créneaux à 5 secondes alignés sur une grille de 15 s au départ, tous dans la même fenêtre UTC de 5 min. `TICK` → au plus une requête par actif en parallèle par créneau : POST JSON fixe `https://api.hyperliquid.xyz/info`, type l2Book, coin seul, sans authentification, redirection ni réessai ; délai 2 s, corps borné 256 Kio. Réutiliser le transport borné sans modifier le pilote. Créneau manqué de plus de 500 ms : aucune requête de rattrapage. Mesurer départ réel, réception, retard de départ et durée, distincts du créneau logique. Erreur réseau → trou, aucune réponse brute en erreur. En cas de 429 arrêter les lots suivants. Fin bornée, aucun service persistant. `FINISH` → rapport JSON stdout, incomplet si trous, jamais de réussite de marché fictive. Relecture locale sans réseau des mêmes mesures.
- Série de liquidité à 5 s et sous-échantillon strict à 15 s (indices 0,3,6,9). Au premier créneau uniquement, figer pour chaque actif la quantité = médiane du notionnel historique des ouvertures C arrondie au centime / milieu initial (BTC 659,26 ; ETH 571,69 ; SOL 499,67 ; XRP 539,40 USD). Pas de remplacement d'une référence absente. Deux sondes fictives par actif et cadence à ±5 pb du milieu initial (LONG en dessous, SHORT au-dessus), publiées à réception du premier carnet. Utiliser les acteurs XState de P2.0r, pas de nouvelle machine financière. Les prochains créneaux seulement alimentent `SAMPLE` ou `MISS`, `requestAt` logique ; réception réelle. Conserver le premier contact, continuer la série de liquidité indépendante. `HALT` à la fin de la minute, pas de fausse clôture à cinq minutes, pas de PnL. `failed` et `halted` restent soumis à `RESET` explicite.

## Invariants

1. 48 lectures au maximum, poids 96 ; [API L2](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#l2-book-snapshot), [limites partagées](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits). Aucun flux privé, secret, ordre, déploiement, collecte prospective réservée ou modification des stratégies. Données de prix publiques seules, sans en-têtes ni identifiants locaux.
2. Ne pas déduire d'une minute de profondeur un prix d'exécution garanti, une cadence optimale ou une amélioration historique. Ne pas confondre demande fictive indépendante et position détenue. Le futur raccordement en lecture seule requiert un protocole distinct.

## Vérification requise

- V1 : format, identités, horloges, carnets anormaux, profondeur, spread et VWAP deux sens, limites numériques.
- V2 : transport injecté hors ligne, borne de requêtes et absence de réessai, grille, retard, refus 429, trous, ancre absente, premier contact et arrêt.
- V3 : un essai explicite, relecture déterministe et vérification indépendante des résultats ou des indisponibilités ; rapport daté et limites.
