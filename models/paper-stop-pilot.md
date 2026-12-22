# P2.1d — Essai ponctuel du relais local sur données publiques

Statut : normatif (2026-12-22). Une exécution supervisée après validation humaine explicite.

## Constat

[Le précédent instantané C](../docs/analysis/paper-stop-shadow-2026-12-22.md) était à plat. [P2.1c](paper-stop-feed.md) a testé la reprise sur une grille synthétique figée. Le Worker publié n’a pas d’entrée distante pour Node. Utiliser son bundle vérifié sous Miniflare à l’heure réelle, sans créer de route ni modifier les grilles historiques.

## Résolution pure et effets

`resolvePaperStopPilot({now,publishedAt,rows})` → refus fermé de [P2.0v](paper-stop-shadow.md) ou quatre événements PUBLISH révision 12, identités locales P2.1a, position protégée ou null, horodatage réel après calcul. Projection pure ; réutiliser les machines XState du [relais](paper-stop-cloud.md), une par produit, sans nouvelle stratégie. Coquille Node 22 : vérifier manifeste et empreinte avant réseau, stockage temporaire neuf et RPC locaux uniquement.

- `START` explicite `--public-once` uniquement, départ entre +60 et +120 s d’une clôture 5 min UTC le 22 décembre 2026. Horloge croissante. Quatre demandes anonymes de 212 bougies closes ; mêmes contrôles, empreinte et vrai moteur C en douze pas que P2.0v (préparation ≤45 s). Aucun changement de son CLI. Publication après calcul uniquement. Vérifier chaque séquence et état RPC complet contre Node, mesurer le délai de confirmation locale. Aucun rattrapage avant confirmation.
- `PUBLISH` → `flat` ou `watching`. Si une position C existe : au plus douze créneaux UTC de 5 s à partir du premier multiple ≥ publication, avant la prochaine clôture. Un `RESERVE` durable confirmé avant chaque lecture utile, `BOOK` ou `UNAVAILABLE`, `MISS` sans requête si retard >500 ms. Même trame pour 5/15 s ; rien à plat, après les deux contacts ni hors fenêtre. Premier contact, profondeur et trous par cadence ; `STOP` final sans liquidation, données censurées. Aucune reprise en cas de réponse incertaine.
- Si et seulement si les quatre publications sont à plat : aucune lecture pour C. `STOP` des relais puis un unique témoin indépendant [P2.0s](paper-stop-market.md) sur quatre actifs, douze créneaux communs de 5 s. Rapporter séparément validité, couverture, spread et délais de transport, sans attribuer les sondes fictives à C. Jamais cumuler les deux parcours.
- Transport borné existant : POST public `https://api.hyperliquid.xyz/info`, `candleSnapshot` ou `l2Book` uniquement, sans identifiant, redirection ni réessai. Corps ≤256 Kio ; 30 s bougies, 2 s L2, départ L2 dans les 500 ms. HTTP 429 → arrêter après le lot en cours, `RATE_LIMIT` ; erreur de grille, horloge régressive, dépassement du budget, divergence RPC ou lecture incertaine → refus. `failed` et `halted` stables jusqu’à `RESET` hors session. Aucun second essai, même à plat ou sur erreur. Durée bornée par la clôture suivante ; nettoyage local dans tous les cas.

## Invariants

1. Maximum absolu 4 + 48 requêtes, une seule session. Ni secret, compte, ordre, nouvelle route, déploiement, service permanent, campagne ou changement des portefeuilles. Aucun envoi de données C à Hyperliquid. Aucun accès aux archives réservées.
2. Sortie JSON technique limitée aux horodatages, empreintes, états, compteurs, mesures et contacts ; pas de solde, historique de décisions, corps HTTP d’erreur ni rendement. Une absence de contact n’est pas un gain nul. Ne pas chercher un autre créneau pour obtenir une position.
3. Les commandes historiques et leurs résultats restent inchangés. La connexion distante privée, l’évaluation financière et l’activation continue restent hors périmètre.

## Vérification requise

- V1 — fenêtre, identité, position, projection et refus des données invalides ; aucune requête hors fenêtre ou sans option.
- V2 — scénarios injectés à plat et protégé, réservation avant lecture, partage, censure, arrêt 429, divergence, trous et absence de relance. Test du bundle sous workerd sans réseau et régression P2.0v/P2.1c.
- V3 — si autorisé, un essai public unique ; contrôler hors ligne les horodatages, l’empreinte des données normalisées et les compteurs ou le refus. Rapport daté et limites, sans estimation de performance.
