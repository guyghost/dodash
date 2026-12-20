# P2.0b — Entrées BTC et XRP, 20 décembre 2026

**Conserver C comme témoin.** Les trois variantes gagnent sur l’archive utilisée pour choisir les hypothèses, mais aucune ne garde son avantage si l’on retire la meilleure journée pour son écart avec C. Il s’agit d’un diagnostic historique, pas d’une validation indépendante.

[Protocole](../../models/paper-asset-entry.md) · [Référence par actif](paper-abc-assets-2026-12-20.md) · [Données, transactions et appariements](evidence-paper-asset-entry-2026-12-20.json)

## Portefeuille simulé

Du 28 novembre au 15 décembre 2026 UTC, 4 × 10 000 USD fictifs, mêmes prix, glissement, commissions et suivi ATR. Une seule modification par rejeu. Le net inclut déjà les frais. L’exposition est la moyenne brute ; la baisse maximale est calculée sur la valeur du portefeuille à cinq minutes.

| Variante | Intentions omises | Trades clos | Net USD | Frais USD | Baisse max. | Exposition | Net à +4 pb |
|---|---:|---:|---:|---:|---:|---:|---:|
| C | 58 | 113 | 119,85 | 35,85 | 0,1507 % | 0,3590 % | 66,43 |
| BTC : rétablir les SHORT breakout seuls | 34 | 129 | 125,57 | 40,49 | 0,1568 % | 0,3914 % | 63,58 |
| BTC : sans LONG | 87 | 90 | 122,75 | 26,31 | 0,0813 % | 0,2550 % | 81,61 |
| XRP : sans SHORT | 69 | 106 | 126,54 | 33,89 | 0,1507 % | 0,3349 % | 76,04 |

| Écart avec C, USD | Net | À +4 pb | Meilleure date | Hors cette date | Hors meilleur écart individuel |
|---|---:|---:|---|---:|---:|
| BTC : rétablir | +5,72 | −2,85 | 3 déc. | −11,61 | −7,40 |
| BTC : sans LONG | +2,90 | +15,18 | 11 déc. | −10,78 | −4,84 |
| XRP : sans SHORT | +6,69 | +9,61 | 30 nov. | −0,19 | +2,10 |

Sensibilités séparées, sans modifier les exécutions. Surcoût : 0,0004 × notionnel exécuté, entrées et sorties. Date : soustraire aux deux portefeuilles leur variation de valeur sur la même date UTC (début de bougie, journées partielles incluses). Écart individuel : retrancher le plus grand delta positif des entrées appariées par actif, sens, instant et prix d’exécution. Les montants sont arrondis après calcul.

## Pourquoi les résultats changent

- **BTC, SHORT rétablis.** Sur 24 intentions bloquées par C, le rejeu ajoute 17 entrées breakout seules, dont neuf gagnantes (+6,38 USD net). Un LONG EMA de +0,66 disparaît ; les 112 entrées communes varient de −0,0017 USD. Le SHORT du 3 décembre à 09:30 UTC rapporte à lui seul 13,12 USD. La baisse maximale de BTC passe de 0,321 % à 0,395 %. Les 17 SHORT ne reproduisent pas les +11,26 USD de la référence sans suivi ATR. Ne pas lever le filtre.
- **BTC, LONG.** Dans C, breakout seul : 9 gains sur 18, −2,13 USD ; EMA seule : 2 sur 5, −0,77 USD. Ensemble : +6,63 avant commissions aux prix exécutés, puis 9,53 de commissions, soit −2,90 net. Sans LONG, 28 intentions BUY sont omises, 23 trades disparaissent, aucune nouvelle entrée, 90 communes inchangées à l’arrondi. La baisse maximale diminue, mais l’exposition aussi. Les huit SHORT restants dépendent d’une confluence à +4,57 qui compense sept EMA seules à −2,76. Examiner les coûts plutôt qu’interdire une direction.
- **XRP, SHORT.** Les sept entrées de C sont toutes issues d’EMA seule. Elles perdent 4,73 USD avant commissions et 6,69 après. Le rejeu bloque 23 intentions SELL contre 12, sans créer de nouveau trade. Les 106 entrées communes apportent +0,005 USD d’écart. Le net XRP passe de 24,45 à 31,14 USD. Les deux pertes du 30 novembre totalisent 6,88 USD. Les sept observations se concentrent sur cinq jours ; elles ne renseignent pas sur les SHORT en confluence.

| Entrée SHORT XRP UTC | Durée arrondie (min) | Net USD |
|---|---:|---:|
| 30 nov. 12:00 | 55 | −4,33 |
| 30 nov. 17:55 | 195 | −2,56 |
| 1 déc. 15:20 | 30 | −4,59 |
| 2 déc. 09:15 | 45 | +3,83 |
| 2 déc. 15:15 | 95 | −3,17 |
| 3 déc. 01:20 | 20 | −2,40 |
| 4 déc. 02:00 | 45 | +6,53 |

## Reproduction locale

Depuis la racine, dépendances compilées, Node 22.23.3 et SWI-Prolog :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-asset-entry
d=$(mktemp -d)
PAPER_ASSET_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-asset-entry.test.mjs &&
  cmp "$d/result.json" docs/analysis/evidence-paper-asset-entry-2026-12-20.json
```

- V1 : `P2.0b V1 — intention nette A0` : 672 combinaisons valides et refus d’entrées invalides.
- V2/V3 : `V2/V3 — repeated A0 engines, frozen C, attributed fills, costs and matched entries` : deux passes par variante, 19 196 lignes par comparaison, concordance agent/miroir, empreintes propres à chaque moteur répétées, témoin P1.5g et P2.0a, frais des deux côtés et résultat recalculé par quantité signée × variation de prix − frais. Sortie exclusive, test ignoré sans chemin explicite.
- Les empreintes des deux études prospectives sont inchangées. Aucune donnée réservée utilisée, aucune activation ni modification des stratégies déployées.
