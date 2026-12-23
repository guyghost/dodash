# P2.1i — Deux publications C sur données publiques, 23 décembre 2026

**Deux publications confirmées, aucune position ouverte aux instants observés.** Le collecteur a effectué les huit requêtes de bougies prévues et aucune lecture de carnet. Ce résultat valide son abstention en l’absence de protection, mais ne teste pas le remplacement d’un stop sur marché réel.

## Essai public unique

[Protocole](../../models/paper-stop-collector.md) · [Revue](../../models/paper-stop-collector.review.md) · [Relevé technique](evidence-paper-stop-collector-2026-12-23.json)

Le collecteur Node 22.23.3 a démarré à 08:46:19,894 UTC sur les contrats BTC, ETH, SOL et XRP. Source : [API publique Hyperliquid](https://api.hyperliquid.xyz/info), sans authentification. Ce livre de paper trading est reconstruit localement ; il ne décrit pas les avoirs des portefeuilles actifs.

| Clôture UTC | Entrées par produit | Dernière réponse UTC | Publication UTC | Délai après dernière réponse |
|---|---|---|---|---:|
| 08:45 | 212 bougies closes | 08:46:20,496 | 08:46:38,897 | 18,401 s |
| 08:50 | Connecteur et nouvelle bougie | 08:51:00,425 | 08:51:01,962 | 1,537 s |

Le délai de démarrage de 19,003 s inclut le réseau et douze pas de calcul. Le second lot contient la dernière bougie déjà reçue, vérifiée à l’identique, et une seule nouvelle bougie. Le moteur conserve son livre d’un lot à l’autre. Les instants de publication sont les dates des événements soumis au journal local, pas des acquittements distants. La boucle ne peut utiliser la nouvelle protection qu’après validation de la transaction.

La fenêtre de lecture comporte douze créneaux UTC de 08:50:50 à 08:51:45 inclus, par pas de cinq secondes. Elle ne prétend pas couvrir toute la durée de vie des positions. Les lectures FAST_15 partagent le même carnet que FAST_5 si les deux cadences sont encore utiles. Une réponse arrivée après changement de révision est écartée. La fin de l’essai ne liquide rien.

## Vérification

- **V1 — modèle.** `paper-stop-collector.test.ts` et `paper-stop-collector.machine.test.ts` : parité XState et cœur pur jusqu’au plafond de 8 + 48 tentatives, horloge, révision, contact, révocation, réponse périmée et arrêt.
- **V2 — intégration locale.** `paper-stop-collector-engine.test.mjs` contrôle le vrai calcul Tau/C, les empreintes des deux livres synthétiques et le refus d’un connecteur modifié. Dans un essai injecté distinct, SOL protégée à la révision 12 puis à plat à la révision 13 : trois lectures, dont une partagée. Horloge virtuelle, aucune mesure de latence sur cet essai. `paper-stop-collector.test.mjs` vérifie également un calcul lent : quatre départs sur l’ancienne révision, huit sur la nouvelle et une réponse en vol exclue ; les deux contacts arrêtent les lectures. `paper-stop-collector-market.test.mjs` et `paper-stop-collector-storage.test.mjs` vérifient limites, réservation durable, concurrence, reprise locale, perte, 429 et STOP. Une session publique interrompue n’est pas relancée.
- **V3 — rapprochement indépendant.** Relecture Python/SQLite des 20 événements : 1 départ, 8 réservations uniques, 8 réponses, 2 publications après la dernière réponse de chaque lot, 1 fin à 08:51:50,002 UTC. De 366 à 567 ms entre réservation et résultat. Publication incrémentale 1,962 s après le réveil prévu à 08:51:00. Aucun appel en attente. La commande `report` reproduit le relevé octet pour octet sans modifier la base. SHA-256 du relevé : `fa331a99cacc78624058c9d14c279a7b8a309010d5dd36946ad48352eccd583d`.

## Reproduction sans réseau

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-collector
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-collector
```

Avec le journal local original seulement, `node apps/agent/scripts/paper-stop-collector.mjs report "$journal"` produit le relevé en lecture seule. La base SQLite n’est pas versionnée. Le JSON ne contient ni le livre complet ni les réponses brutes : il ne permet pas de recalculer la stratégie depuis le marché. L’autorisation ponctuelle est consommée, y compris si C reste à plat.

## Limites

Aucune estimation de gain ni validation financière de FAST_5 ou FAST_15. Aucun ordre réel, déploiement, service permanent ou changement des campagnes réservées. Avant une collecte autonome, il reste notamment à vérifier la supervision depuis une infrastructure indépendante, le budget réseau partagé et le comportement de la cible. La journée du 31 janvier 2027 n’est pas activée.
