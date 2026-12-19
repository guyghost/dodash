# P1.5b — Où les SHORT perdent-ils de l’argent ?

**Les entrées SHORT `breakout` seules perdent 27,06 USD, dont 8,91 USD avant commissions.** Les autres SHORT compensent une partie de ce déficit. BTC gagne même 13,08 USD à la baisse. Ce constat ne suffit pas à décider de supprimer les SHORT.

[Mesures et 162 positions](evidence-paper-direction-2026-12-19.json) · [Référence A0](paper-breakout-comparison-2026-12-19.md) · [Diagnostic des sorties](p7-limits-and-exits-2026-12-19.md).

## Résultats en USD

Portefeuille A0, quatre poches de 10 000 USD, bougies de cinq minutes, archive du 15 décembre 2026. Le brut utilise les prix réellement simulés, glissement inclus. Les commissions couvrent les deux exécutions. Les arrondis sont indépendants.

| Direction | Gains / positions | Brut | Frais | Net | Net moyen | Profit factor |
|---|---:|---:|---:|---:|---:|---:|
| LONG | 49 / 80 | +115,12 | 27,91 | +87,21 | +1,09 | 1,75 |
| SHORT | 43 / 82 | +9,22 | 28,21 | −19,00 | −0,23 | 0,88 |
| Total | 92 / 162 | +124,34 | 56,13 | +68,21 | +0,42 | 1,25 |

Les frais font basculer le résultat SHORT sous zéro, mais expliquent peu l’écart avec les LONG : ils ne diffèrent que de 0,30 USD. Parmi les SHORT, les 43 gains rapportent 3,30 USD en moyenne contre 4,12 USD perdus sur les 39 pertes.

## Actif et stratégie d’entrée

| Actif | LONG : n / net | SHORT : n / net | Dont SHORT breakout seul : n / net |
|---|---:|---:|---:|
| BTC | 22 / −3,87 | 25 / +13,08 | 17 / +11,26 |
| ETH | 24 / +30,67 | 24 / −17,34 | 13 / −22,33 |
| SOL | 19 / +27,88 | 17 / −4,44 | 8 / −12,37 |
| XRP | 15 / +32,53 | 16 / −10,30 | 9 / −3,61 |

| Entrée | LONG : n / net | SHORT : gains / n | Brut SHORT | Frais SHORT | Net SHORT |
|---|---:|---:|---:|---:|---:|
| breakout seul | 52 / +53,09 | 22 / 47 | −8,91 | 18,15 | −27,06 |
| ema-cross seul | 25 / +15,05 | 19 / 33 | +9,32 | 9,36 | −0,04 |
| Les deux | 3 / +19,07 | 2 / 2 | +8,80 | 0,70 | +8,10 |

Sur XRP, `ema-cross` seul perd davantage en SHORT (−6,69 USD) que `breakout` seul. Les cinq entrées conjointes sont gagnantes, effectif trop faible pour en faire une condition. Aucun contributeur RSI à l’entrée ; les signaux RSI interviennent en sortie.

## Durée et sortie

| Temps entre exécutions | LONG : n / net | SHORT : n / net |
|---|---:|---:|
| < 15 min | 16 / +52,57 | 20 / +1,74 |
| [15, 30[ min | 21 / +39,07 | 22 / −7,62 |
| [30, 60[ min | 19 / −19,98 | 22 / −8,10 |
| ≥ 60 min | 24 / +15,55 | 18 / −5,02 |

La durée finale n’est pas connue à l’entrée. Ces groupes ne mesurent pas le résultat d’une clôture forcée à 15 minutes.

| Motif effectif | LONG : n / net | SHORT : n / net |
|---|---:|---:|
| Stop-loss | 24 / −106,94 | 34 / −151,14 |
| Stop suiveur | 21 / +47,98 | 20 / +41,33 |
| Stop prioritaire sur limite en attente | 11 / +47,65 | 11 / +23,49 |
| RSI suracheté / survendu | 16 / +66,28 | 14 / +56,05 |
| Prise de profit | 4 / +37,48 | 2 / +15,03 |
| Retournement du leader | 4 / −5,25 | 1 / −3,75 |

Le stop-loss intervient sur 41,5 % des SHORT contre 30,0 % des LONG, pour une perte moyenne similaire (4,45 contre 4,46 USD). Parmi les SHORT, 22 stops sur `breakout` seul coûtent 116,15 USD (5,28 par stop), contre 34,99 USD pour 12 sur `ema-cross` seul (2,92). Les tailles varient : il s’agit d’une contribution en dollars, pas d’une comparaison à risque unitaire constant.

Par exécution, les SHORT se répartissent en 54 MARKET ordinaires (−109,81), 11 MARKET prioritaires (+23,49) et 17 LIMIT (+67,33). Les stops répondent à des mouvements défavorables : leurs pertes ne mesurent pas ce qu’aurait rapporté leur suppression.

## Robustesse et suite

Les sorties couvrent 17 dates UTC du 29 novembre au 15 décembre. Les six SHORT clôturés le 11 décembre perdent 21,34 USD. Sans cette seule date, la somme des autres SHORT devient **+2,35 USD**. À l’inverse, hors 3 décembre, elle descend à −43,22 USD. Ce calcul retire des lignes comptables, sans rejouer les décisions. Marchés corrélés, petits groupes et réutilisation de l’archive interdisent de sélectionner une exception par actif.

Prochaine question : un rejeu LONG-only à capital et plafonds inchangés améliore-t-il le net et le risque après réallocation des occasions ? Comparer aussi les entrées LONG conservées, nouvelles et perdues, l’exposition et les frais. Les +87,21 USD observés ne sont pas une prévision de ce rejeu. Ne pas utiliser la fenêtre prospective réservée à P1.1b.

## Reproduction hors ligne

Le [test](../../apps/agent/scripts/paper-direction.test.mjs) observe les ordres de l’allocateur réel après filtrage, sans modifier son retour. Il rattache les exécutions à la décision d’origine par produit, identifiant et clôture parente. Une confluence compte une fois. Pour les sorties automatiques, le code du signal prévaut sur l’identifiant de stratégie de substitution. Une annulation `PRIOR_STOP` qualifie séparément la réduction prioritaire. Durées calculées en millisecondes ; profit factor nul au sens JSON (`null`) si aucune perte.

```sh
d=$(mktemp -d)
PAPER_DIRECTION_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-direction.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-direction-2026-12-19.json
```

Contrôles : empreinte des 19 196 lignes du miroir identique à A0, 324 exécutions, quantités soldées intégralement, brut moins frais rapproché du réalisé à chaque clôture, totaux des deux directions et comparaison binaire de deux exécutions du diagnostic.
