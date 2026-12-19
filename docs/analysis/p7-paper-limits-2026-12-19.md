# P1.3a — Le coupe-circuit P7 bloque des achats, pas la perte déjà subie

**Conserver le contrôle en simulation.** Les limites synchronisées refusent neuf achats sur cinq journées et améliorent le PnL net historique de 165,40 USD, sans réduire le recul maximal. La pire perte journalière nette s’aggrave de 26,65 USD. Rien ne justifie une activation sur cette seule archive.

[Résultats et refus détaillés](evidence-p7-paper-limits-2026-12-19.json) · [Modèle](../../models/p7-paper-limits.md) · [Audit initial](p7-limits-and-exits-2026-12-19.md)

| B2, 4 × 10 000 USD | Témoin | Limites synchronisées |
|---|---:|---:|
| Capital final | 90 851,16 | 91 016,56 |
| PnL net (USD) | +50 851,16 | +51 016,56 |
| Rendement cumulé | +127,13 % | +127,54 % |
| Recul maximal | 32,5275 % | 32,5275 % |
| Exposition brute moyenne / équité | 35,448 % | 35,417 % |
| Exposition brute maximale (USD) | 109 045,06 | 109 184,89 |
| Ordres exécutés | 647 | 643 |
| Frais (USD) | 1 762,97 | 1 762,38 |
| Pire variation avant ordres (USD) | −13 057,17 | −13 083,76 |
| Pire variation nette (USD) | −13 068,50 | −13 095,15 |
| Pire rendement journalier | −11,221 % | −11,227 % |

### Lecture des refus

Le 10 décembre 2024 à 00:00 UTC, les quatre positions perdent ensemble 4 943,60 USD avant ordres. Le premier refus porte sur 1 154,44 USD de BTC. Le candidat refuse également les achats ETH et SOL mais conserve la réduction XRP. Les historiques sont identiques avant cette journée. Après elle, les positions divergent : les huit achats repérés sur la trajectoire témoin ne prédisent donc pas les neuf refus du candidat, ni la différence de quatre exécutions.

Les neuf refus (27 477,86 USD de notionnel proposé, pas de perte évitée) proviennent exclusivement de `CONSOLIDATED_DAILY_LOSS_LIMIT`. Aucun rejet individuel, local ou brut. Le dimensionnement B2 est déjà sans levier ; les plafonds relatifs constituent un contrôle redondant ici. Le 11 octobre 2025, les deux portefeuilles subissent leur pire journée. Un refus d’augmentation après une baisse ne protège pas les positions détenues pendant cette baisse.

### Méthode et vérification

Archive journalière Hyperliquid [B2 du 15 décembre](paper-optimization-2026-12-15.md), 2 037 décisions journalières par portefeuille, fenêtres de 240 bougies, mêmes frais (6 pb) et glissement (2 pb). Les quatre variations sont calculées avant tout ordre. Seul le candidat applique le seuil de −2 500 USD, coûts des règlements antérieurs de la journée inclus. La prévisualisation pure du broker ne modifie pas le livre en cas de refus. Chaque clôture rapproche équité, variation et coûts. Aucun ajustement du seuil, aucune donnée prospective. Ce rejeu n’évalue ni les pannes du runtime ni les exécutions réelles.

- [V1/V2](../../models/p7-paper-limits.test.ts) : grille, permutations, seuils, coûts, réinitialisation, invalidités et solvabilité.
- [V2/V3](../../apps/agent/scripts/paper-risk-observations.test.mjs) : ventes, inversion et kill switch ; reproduction de B2, indépendance des livres et répétition des deux traces. Deux lancements ont produit des rapports identiques à l’octet près.

Depuis la racine, sources `f5b14fc` :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
P7_LIMITS_REPORT="$out/report.json" pnpm --filter @dodash/agent test scripts/paper-risk-observations.test.mjs
cmp docs/analysis/evidence-p7-paper-limits-2026-12-19.json "$out/report.json"
```
