# P2.0e — Prendre les bénéfices au marché ?

**Garder la prise de bénéfice passive de C.** Le marché immédiat gagne 3,81 USD sur l’archive, mais une seule position BTC apporte 3,85 USD d’écart. Ni la fréquence de réussite ni le risque maximal ne s’améliorent sensiblement. Ce résultat exploratoire ne justifie pas un changement de politique.

[Protocole](../../models/paper-immediate-take-profit.md) · [Rejeux et différences par entrée](evidence-paper-immediate-take-profit-2026-12-20.json) · [Diagnostic des 35 stop-loss](paper-stop-diagnostic-2026-12-20.md)

## Comparaison complète

Du 28 novembre au 15 décembre 2026 UTC, 40 000 USD fictifs répartis en quatre poches. Seule la route d’exécution de `PAPER_TAKE_PROFIT` change. Le prix de référence est la clôture disponible, même si la cible n’a été touchée qu’en cours de bougie. Le marché ajoute 2 pb de glissement défavorable et 6 pb de commission. Les stops restent prioritaires.

| Mesure | C, passive | TP_MARKET |
|---|---:|---:|
| Net USD | 119,85 | 123,67 |
| Commissions USD, déjà déduites | 35,85 | 37,65 |
| Volume exécuté USD, deux jambes | 133 561,15 | 133 567,58 |
| Positions gagnantes / closes | 72/113 | 72/113 |
| Facteur de profit | 1,839 | 1,865 |
| Baisse maximale à cinq minutes | 0,15071 % | 0,15070 % |
| Exposition brute moyenne | 0,3590 % | 0,3550 % |
| Net USD avec +4 pb par exécution | 66,43 | 70,24 |

| Actif | Positions | Net C | Net immédiat | Écart USD |
|---|---:|---:|---:|---:|
| BTC | 31 | −1,08 | +3,22 | +4,30 |
| ETH | 34 | +44,34 | +43,45 | −0,89 |
| SOL | 27 | +52,15 | +51,75 | −0,40 |
| XRP | 21 | +24,45 | +25,25 | +0,80 |

Écarts calculés avant arrondi. Pas d’entrée ajoutée ou absente : les 113 clés (actif, sens, heure, prix) sont communes, sans exiger la même taille. Les deux bras ont les mêmes 14 déclenchements. Dans C, sept limites sont exécutées, six annulées par un stop et une expire. Dans la variante, les 14 sorties sont exécutées immédiatement.

## Concentration et contrôles

- Le [calcul à positions constantes](paper-exit-cost-2026-12-20.md) prévoyait +3,8188 USD pour les prises de bénéfices seules, pas les +6,01 de toutes les sorties passives. Le rejeu complet donne +3,8134 USD : +3,8167 sur les 14 positions ciblées et −0,0033 sur les autres. Les huit cibles atteintes en clôture contribuent +4,24 USD, les six touchées seulement par la mèche −0,43. Ce découpage a posteriori ne valide pas une troisième règle.
- Le LONG BTC du 9 décembre passe de +8,08 à +11,93 USD. Hors cette position : −0,04 USD d’écart. En retranchant plutôt la variation du 9 décembre UTC aux deux bras (date de début de bougie), l’écart est également de −0,04. Aucun retrait de bougie dans le moteur. Le stress de coût retire 0,0004 × volume à chaque bras, sans recalculer les ordres : avantage +3,81 USD.
- Une entrée passive XRP à 0,92921 est suivie d’une sortie à 0,941841594 au même cycle, 1 ms après son règlement. La clôture à 0,94203 suffit à déclencher la cible, sans exploiter la mèche d’entrée. Les deux règlements et leurs frais donnent +10,50 USD. Le calcul existant qui accepte deux règlements ordonnés est utilisé sur ce bras ; les deux portefeuilles finissent sans position ni ordre en attente. Seules les données historiques sont chargées.

## Reproduction locale

Depuis la racine, packages compilés, Node 22.23.3 et SWI-Prolog local :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-immediate-take-profit
d=$(mktemp -d)
PAPER_TP_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-immediate-take-profit.test.mjs &&
  cmp "$d/result.json" docs/analysis/evidence-paper-immediate-take-profit-2026-12-20.json
```

V1 : 12 cas `P2.0e V1` et `V1` (sens, déclencheurs, priorités, invariance et refus). V2/V3 : `C and TP_MARKET twice, actual close fills and paired economics`, deux passes par bras sur agent et miroir, quatre comparaisons de 19 196 observations. Réconciliation de C avec P2.0b et des 14 tentatives avec P2.0d. Empreintes des campagnes réservées inchangées. Aucune activation.
