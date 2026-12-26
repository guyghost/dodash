# P2.1u — Du portefeuille calculé à la clôture suivante

26 décembre 2026 UTC · Node 22.23.3 · [Modèle](../../models/paper-stop-market-window.md) · [Revue](../../models/paper-stop-market-window.review.md) · [Relevé technique](evidence-paper-stop-market-window-2026-12-26.json)

**Essai public unique : `MATCH` sur le passage de 12 à 13, sans position ouverte à la publication du pas 12.** Le moteur a reconstruit le même état après redémarrage. Aucune lecture L2 n’était requise (`NOT_REQUIRED`). Il n’y a donc pas de preuve de vente sur carnet public, ni de mesure de la qualité d’exécution d’un stop sur le marché.

## Essai public — 26 décembre UTC

Huit POST anonymes `candleSnapshot` vers [Hyperliquid](https://api.hyperliquid.xyz/info). Aucun autre appel, aucun compte, aucun ordre. L’autorisation a été consommée au premier essai, sans relance.

| Étape | Heure UTC |
|---|---|
| Clôture de référence T | 00:40:00,000 |
| Départ | 00:41:01,202 |
| Dernière réponse du premier lot enregistrée | 00:41:01,604 |
| Publication du pas 12 | 00:41:13,205 |
| Règlement sans vente enregistré | 00:41:22,934 |
| Clôture suivante | 00:45:00,000 |
| Réservations du second lot | 00:46:00,003 à 00:46:00,011 |
| Dernière réponse enregistrée | 00:46:00,374 |
| Pas 13 enregistré | 00:46:09,264 |
| Verdict après rejeu hors réseau | 00:46:18,728 |

Le pas 12 a été publié 12,003 s après le départ. Le pas 13 est disponible **69,264 s après sa clôture** : 60 s d’attente prévues, puis 9,264 s pour lire, contrôler et calculer. Le budget de 110 s après cette clôture est respecté. Ce délai ne mesure pas la latence d’une vente.

## Principe

Contrairement à [P2.1t](paper-stop-depth-settlement-2026-12-25.md), aucun portefeuille synthétique fixe n’est requis. Les 212 bougies par produit donnent 200 bougies d’échauffement et douze pas reconstruits, **pas une heure de surveillance**. Le moteur vérifie l’origine du portefeuille à partir des entrées conservées. Les carnets ne sont demandés que pour les positions longues protégées, sans ordre concurrent sur la même poche. Pas de sondage à plat, contrairement à [P2.1s](paper-stop-market-replay-2026-12-25.md).

Le premier contact arrête les lectures de la position concernée. La vente paper exige une observation sans trou et suffisamment de volume pour toute la quantité. Son prix moyen pondéré vient des offres d’achat du carnet ; les frais sont de 6 points de base. Le règlement est enregistré **avant** de lire les quatre paires de bougies suivantes. Chaque paire doit reproduire exactement la dernière bougie du premier lot, puis fournir la nouvelle clôture. Les huit lignes du second lot ne représentent que quatre nouvelles bougies.

## Répétitions hors réseau

Bougies synthétiques décalées au 26 décembre, T = 12:00 UTC, horloge injectée. Ces résultats ne sont pas ceux du marché public.

| Scénario | L2 valides / réservés | Contacts | Ventes paper | Verdict |
|---|---:|---:|---:|---|
| Franchissement sur deux niveaux, puis rebond | 2 / 2 | 1 | 1 | `MATCH` |
| Témoin sans contact | 47 / 47 | 0 | 0 | `MATCH` |
| À plat | 0 / 0 | 0 | 0 | `MATCH` |
| Lecture manquante avant contact | 1 / 2 | 1 | 0 | `INCOMPLETE` |
| Profondeur insuffisante | 2 / 2 | 1 | 0 | `INSUFFICIENT_DEPTH` |

Le témoin couvre tous les créneaux de T+65 à T+295 s. Les deux veto n’ont déclenché aucune lecture du second lot. Contrôle séparé des cinq bases en lecture seule : chronologie, clés de réservation, grilles et raccords, empreintes, couverture et rapprochement du registre des ventes. Pour la vente synthétique, recalcul du montant sur les deux niveaux et de la commission à moins de 10⁻⁹ USD près. Les trois parcours terminés ont également été revérifiés dans de nouveaux processus sans `fetch`.

## Vérification

- **V1** — `models/paper-stop-market-window{,.machine}.test.ts` : `matches the reducer over all 8 candles, 188 protected L2 reservations…`, `flat with or without a pending limit…`, `retains the independent sale…`, `admits PAPER_WAKE positions…` et tests des échéances, horloges, ordres concurrents et terminaux. L’exception native de 1 ms n’élargit pas P2.1t.
- **V2** — `packages/backtest/test/abc-market-window.test.ts` : `settles a regenerated multi-level contact once…`, `consumes each window authorization…`. Dans `apps/agent/scripts/paper-stop-market-window{,-engine,-store}.test.mjs` : `durable anonymous reads…`, `a missed book before contact…`, `rejects a rehashed but economically forged prefix…`, `checks the raw second response…`, `commits exactly one exit…`, `inspects an interrupted L2 request…`, arrêt, HTTP 429 et confidentialité. Le pas 13 est comparé en entier, y compris les décisions, opérations et omissions, pas seulement le solde. Les deux chemins utilisent le même moteur économique.

- **V3** — contrôle indépendant du journal public en lecture seule : intégrité SQLite, 24 événements ordonnés, huit réservations uniques et résolues, dates et produits des 848 + 8 lignes, raccords bruts, empreintes des sources, du point de reprise 11, du pas complet 12, de la trace, du règlement et du pas 13. Le registre des ventes est vide. Le rapport relu est identique octet pour octet. Une seconde exécution de `verifyWindowJournal` hors réseau a confirmé l’empreinte du pas 13 sans modifier la base. Dans le relevé, `bookHash` identifie le pas complet 12, `settledHash` le portefeuille seul après règlement ; ce dernier est identique au portefeuille initial du pas 12.

Contrôles locaux sur le code de l’essai (`44f796b`) : 1 664 tests modèles, 310 backtest, 1 507 agent réussis (27 ignorés). Parmi eux, 57 tests P2.1u : 13 modèles, 7 backtest et 37 agent. Vérification des types et suite globale : 20 tâches réussies sur 20 chacune. Lint : deux avertissements préexistants. Scan des secrets réussi.

Reproduire les tests ciblés sans collecte publique, après construction des dépendances du projet :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-window
pnpm --filter @dodash/backtest exec vitest run test/abc-market-window.test.ts
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-market-window --maxWorkers=2
```

Avec le répertoire privé original, `node --no-experimental-fetch apps/agent/scripts/paper-stop-market-window.mjs report "$dir"` contrôle et relit le journal, sans redemander les données. Les fichiers de travail (répertoire 0700, fichiers 0600) ne sont pas versionnés. Aucune archive du [holdout](../../models/paper-breakout-holdout.md) n’est utilisée.

## Limites

L’observation s’arrête avant T+300 s. L’intervalle entre cette clôture et la disponibilité du pas 13 n’est pas surveillé, pas plus que les nouvelles entrées du pas 13. Une réservation incertaine ne donne aucun droit de répéter la requête. Pas de service continu, de modification du dashboard, de déploiement Cloudflare ni d’ordre réel.
