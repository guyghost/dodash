# P2.0q — Quel prix après le franchissement d'un stop ?

**Mesurer l'exécution sur un flux plus fin avant de changer C.** À transactions constantes, la référence au seuil améliore le net de 11,58 USD ; avec 4 pb de glissement supplémentaire, il ne reste que 4,14 USD, dont 3,85 le 9 décembre. Le prix réellement accessible après le premier contact n'est pas identifiable avec des bougies de cinq minutes.

## Détection et exécution ne sont pas la même chose

La [politique](../../models/paper-signal-policy.ts) vérifie déjà le plus bas en LONG et le plus haut en SHORT contre le seuil antérieur, après l'entrée. Elle vérifie aussi la clôture contre la protection actualisée. Le [rejeu MARKET](../../models/paper-market-execution.ts) utilise la clôture à +1 ms, pas l'extrême. Ce décalage conventionnel n'est pas une mesure de latence réelle.

Sur les [35 sorties PAPER_STOP_LOSS](paper-stop-diagnostic-2026-12-20.md), 33 touchent le stop porté par la même position **avant** la bougie, sans ouverture au-delà. Pour 19, la clôture aggrave la perte brute de 23,06 USD au total par rapport au seuil. Pour 14, le rebond restitue 11,47 USD. Les deux autres, LONG BTC, ne touchent pas le stop antérieur : leur règlement à la clôture reste intact. Ne pas appliquer rétroactivement le seuil de fin de bougie.

| Décomposition des 35 pertes de C | USD |
|---|---:|
| Entrée → seuil antérieur, hors frais | −105,46 |
| Seuil → clôture, variation signée des 35, y compris deux sans contact | −9,24 |
| Glissement MARKET | −4,00 |
| Commissions d'entrée | −2,00 |
| Commissions de sortie | −11,99 |
| **Net** | **−132,69** |

Les deux sorties sans contact contribuent +2,35 USD à la deuxième ligne. L'écart brut des seuls contacts est donc différent de celui des 35. Le [fichier détaillé](evidence-paper-stop-overshoot-2026-12-20.json) fournit par transaction le stop porté, OHLC, sens, quantité, prix exécuté, budget et coûts. `move` et `slip` sont des coûts à soustraire de `base`.

## Trois scénarios, mêmes décisions

| Référence | Net portefeuille | Net des 35 | Pire stop | Pertes > budget | Écart contre C |
|---|---:|---:|---:|---:|---:|
| C : clôture, 2 pb | 119,85 | −132,69 | −8,16 | 5 | — |
| TRIGGER : seuil, 2 pb | 131,44 | −121,10 | −6,52 | 2 | +11,58 |
| STRESS : seuil, 6 pb | 123,99 | −128,55 | −6,79 | 2 | +4,14 |
| EXTREME : extrême adverse, 2 pb | 95,39 | −157,15 | −9,20 | 7 | −24,47 |

USD, après commission de sortie de 6 pb recalculée sur chaque prix. Les pb du tableau désignent le glissement, pas la commission. Le [budget par poche](paper-risk-allocation-audit-2026-12-20.md) est celui de la décision, proche de 6 USD. Pas de garantie de perte maximale. À prix de référence conditionnel identique, le gain s'annule vers **6,22 pb supplémentaires** de glissement uniforme sur les 33 contacts (interpolation linéaire des coûts, soit environ 8,22 pb au total).

TRIGGER et STRESS utilisent le plus défavorable du seuil et de l'ouverture en cas de saut. EXTREME utilise le plus bas ou le plus haut après coup : c'est une sensibilité défavorable, pas un prix disponible ni une borne garantie. Seules les 33 exécutions avec contact sont réévaluées. Les 80 autres transactions, dont les stops suiveurs et `PRIOR_STOP`, ne changent pas. Ni recalcul de taille, ni modification de l'heure, ni réentrée, ni nouveau drawdown. Les totaux sont arrondis après agrégation.

| Écart contre C, USD | BTC | ETH | SOL | XRP | Hors 9 déc. | Hors 8–12 déc. |
|---|---:|---:|---:|---:|---:|---:|
| TRIGGER | +0,40 | −0,77 | +5,98 | +5,97 | +6,62 | +3,02 |
| STRESS | −2,60 | −2,45 | +4,51 | +4,68 | +0,29 | +0,28 |

Jours UTC de début de bougie de sortie. Les retraits sont comptables. `withoutBest` retranche la meilleure contribution journalière positive s'il en existe une. Le 9 est la meilleure date des deux scénarios au seuil. La concentration sur SOL et XRP ne justifie pas de paramètres par actif.

## Pertes des [trois épisodes simultanés](paper-correlated-risk-2026-12-20.md)

| Décembre UTC | C | TRIGGER | STRESS | EXTREME |
|---|---:|---:|---:|---:|
| 9, 19:05 | −16,13 | −9,45 | −10,06 | −16,64 |
| 12, 12:40 | −6,78 | −6,10 | −6,32 | −6,84 |
| 12, 23:05 | −7,69 | −6,73 | −7,19 | −9,22 |
| **Total depuis les entrées** | **−30,61** | **−22,28** | **−23,57** | **−32,70** |

## Vérification et suite

[Protocole](../../models/paper-stop-overshoot.md) · [Revue](../../models/paper-stop-overshoot.review.md) · [Résolveur](../../models/paper-stop-overshoot.ts) · [Banc local](paper-stop-overshoot.mjs)

- V1 : [tests](../../models/paper-stop-overshoot.test.ts) LONG/SHORT, contact, rebond, saut, absence de contact, horloges, prix, cohérence OHLC, débordement et non-mutation.
- V2 : deux rejeux de 19 196 observations, empreinte C, rapprochement des 35 règlements, comparaison octet par octet. V3 : contrôle indépendant en Python des prix, commissions, nets, pires pertes, budgets et épisodes, écarts par date et par actif dans le JSON.

Depuis la racine, dépendances construites, Node 22.23.3 et SWI-Prolog :

```sh
set -e
pnpm --filter @dodash/models build
out=$(mktemp)
node docs/analysis/paper-stop-overshoot.mjs > "$out"
cmp "$out" docs/analysis/evidence-paper-stop-overshoot-2026-12-20.json
```

Pour aller plus loin, observer hors exécution les premières cotations après contact, avec horodatage, prix acheteur/vendeur, profondeur adaptée à la taille, latence et trous de données. Comparer aux mêmes sorties à cinq minutes sans polluer les campagnes réservées. Une minute préciserait la chronologie mais ne garantirait toujours pas un prix négociable. Aucune collecte ni surveillance supplémentaire activée ici.
