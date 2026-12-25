# P2.1s — Reprise de C et contrôle des carnets sur données publiques

25 décembre 2026 UTC · Node 22.23.3 · Un seul essai local, terminé. [Modèle](../../models/paper-stop-market-replay.md) · [Revue](../../models/paper-stop-market-replay.review.md) · [Relevé technique](evidence-paper-stop-market-replay-2026-12-25.json)

**Parité `MATCH` et couverture `COMPLETE` pour les quatre lectures prévues.** Aucune position ouverte à la publication. Il s’agit d’un contrôle des carnets à plat, pas d’une observation de franchissement, d’une vente ou d’une surveillance continue. Aucun nouvel essai lancé pour chercher un signal.

## Collecte et reprise

Quatre POST `candleSnapshot` et quatre POST `l2Book` vers [Hyperliquid](https://api.hyperliquid.xyz/info), sans authentification ni ordre. Les 212 bougies closes par produit (848 au total) donnent 200 bougies d’échauffement et douze pas de cinq minutes. Les douze pas ont été reconstruits à partir d’un seul lot, et non observés pendant une heure. Le moteur repart d’un livre isolé, sans reprendre les fonds synthétiques de [P2.1r](paper-stop-rollover-2026-12-25.md).

| Étape | Heure UTC |
|---|---|
| Dernière clôture | 23:35:00,000 |
| Départ | 23:36:05,208 |
| Dernière réponse de bougies enregistrée | 23:36:05,601 |
| Publication locale de C | 23:36:12,044 |
| Créneau L2 | 23:36:15,000 |
| Verdict après vérification hors ligne | 23:36:23,273 |

Publication **6,836 s** après départ, dont 6,443 s après la dernière réponse de bougies. Le second processus a restauré le pas 11 et recalculé le pas 12, puis rejoué les douze pas depuis les entrées initiales. Le livre, les décisions, opérations, omissions et états comptables concordent exactement. Les trois empreintes finales coïncident et la trace complète est vérifiée pas à pas. Ces comparaisons utilisent le même moteur de backtest, pas un deuxième modèle économique indépendant.

## Carnets

Contrairement au [collecteur P2.1i](../analysis/paper-stop-collector-2026-12-23.md), ce banc réserve une lecture diagnostique par produit, même à plat. Elle ne crée ni quantité, ni prix de sortie. Une lecture ultérieure aurait exigé une position protégée encore sans contact.

| Produit | Délai envoi → réception | Âge du carnet à réception | Niveaux achat / vente |
|---|---:|---:|---:|
| BTC | 322 ms | 781 ms | 20 / 20 |
| ETH | 307 ms | 770 ms | 20 / 20 |
| SOL | 324 ms | 789 ms | 20 / 20 |
| XRP | 319 ms | 787 ms | 20 / 20 |

Les quatre départs sont à +4…+13 ms du créneau. Aucun manque, aucune réservation irrésolue. Ces durées ne mesurent pas la latence d’exécution d’un stop.

## Vérifications et limites

- **V1** — `models/paper-stop-market-replay{,.machine}.test.ts` : fenêtres, budget, séquence, doublons, récupération, veto et parité indépendante de la couverture.
- **V2** — `apps/agent/scripts/paper-stop-market-replay{,-reader,-store,-engine}.test.mjs` : lectures à plat, attente puis exécution d’une limite synthétique, contacts, profondeur insuffisante, péremption, 429, arrêt, contrôle des écritures avant envoi, altération des données et reprise en processus neuf. Répétition intégrée hors réseau avec une position SOL synthétique et un contact.
- **V3** — réouverture SQLite et rapport identique, 21 événements. Contrôle séparé des réservations et réponses, de la grille UTC, des empreintes des entrées, du pas 11, du pas 12 et de la trace ; vérification des horodatages, des deux côtés de chaque carnet, des quantités et du spread positif. Les fichiers de travail privés (0700/0600) ne sont pas inclus dans le dépôt. Le rapport technique ne contient pas les montants du portefeuille, les décisions ni les réponses brutes. Aucun résultat de performance du [holdout](../../models/paper-breakout-holdout.md) n’est consulté ou publié.

Rejouer les tests locaux sans accès au marché :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-replay
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-market-replay --maxWorkers=2
```

Avec le répertoire privé original, `node apps/agent/scripts/paper-stop-market-replay.mjs report "$dir"` relit uniquement le journal, sans requête. L’autorisation de collecte ponctuelle est consommée. Pas de service permanent, de déploiement, de règlement anticipé à prix libre ni de changement du pilote actif.
