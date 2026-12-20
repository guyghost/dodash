# P2.0l — Protéger les gains après un ATR ?

**Conserver C sans palier supplémentaire.** Les deux seuils réduisent le bénéfice sur cet historique. La conclusion dépend fortement du 5 décembre ; elle ne permet pas de généraliser à un autre échantillon. Même hors nouvelle entrée, les deux variantes font moins bien sur les 113 entrées communes.

[Diagnostic des 19 pertes](paper-positive-closes-2026-12-20.md) · [Protocole](../../models/paper-atr-break-even.md) · [Preuves et armements](evidence-paper-atr-break-even-2026-12-20.json) · [Ancien test A0](paper-break-even-2026-12-19.md)

## Simulation sur C, quatre poches de 10 000 USD fictifs

| Activation du seuil net | Gains / clôtures | Net USD | Frais USD | Exposition brute moyenne | Baisse maximale | Net avec +4 pb par exécution |
|---|---:|---:|---:|---:|---:|---:|
| Aucun ajout (C) | 72/113 | 119,85 | 35,85 | 0,359 % | 0,1507 % | 66,43 |
| FIXED_45 | 71/114 | 107,43 | 36,28 | 0,357 % | 0,1508 % | 53,51 |
| ATR_1 | 68/114 | 107,98 | 36,93 | 0,282 % | 0,1460 % | 54,05 |

Une clôture favorable de 45 pb ou d’un ATR courant depuis le prix de revient peut améliorer le stop à partir de la bougie suivante. Entrée déjà incluse dans la base ; prix théorique d’équilibre après 2 pb de glissement et 6 pb de commission MARKET. Ni armement sur la bougie d’entrée ni modification d’un ordre en attente. Le prix de sortie effectif n’est pas garanti. Le stress comptable déduit quatre points de base sur chaque jambe exécutée sans changer les décisions.

## Effet sur les mêmes entrées

| Groupe témoin | Seuil fixe | Un ATR |
|---|---:|---:|
| 19 pertes passées en positif : stops relevés / sorties avancées | 1 / 1 | 8 / 7 |
| Pertes devenues gagnantes | 0 | 3 |
| Écart sur les pertes écourtées | +1,93 | +16,04 |
| 72 gains : protections resserrées / sorties avancées | 19 / 2 | 32 / 9 |
| Gains devenus perdants | 1 | 7 |
| Écart sur les gagnantes écourtées | −7,26 | −20,83 |
| Écart sur les 113 entrées communes | −5,34 | −4,80 |
| Nouvelle entrée SOL | −7,08 | −7,08 |
| Écart total | −12,42 | −11,88 |

Un ATR ramène sept pertes de −17,81 à −1,77 USD, mais les neuf gagnantes écourtées passent de +19,33 à −1,50 USD. Les variations de taille ultérieures expliquent les petits écarts résiduels. Les entrées sont identifiées par actif, sens, instant et prix d’exécution, indépendamment des quantités. Aucune entrée témoin perdue. Sur l’ensemble du portefeuille, ATR_1 améliore ETH et XRP mais dégrade BTC et SOL.

## Concentration et réentrée

Le 5 décembre à 20:15 UTC, un LONG SOL gagne 6,23 USD dans C à 22:00. Les deux variantes arment à 21:05 et sortent à 21:10 pour −0,72 USD. Un autre LONG SOL devient possible à 21:50 et perd 7,08 USD à 22:35. Les deux effets sont distincts : empêcher seulement cette nouvelle entrée n’aurait pas restauré la première gagnante.

En retirant la pire date comparative (5 décembre, environ −14,03 USD), l’écart devient +1,61 USD pour FIXED_45 et +2,15 pour ATR_1. Hors meilleure date comparative, il reste −14,35 (30 novembre) et −17,23 (8 décembre) respectivement. Ce sont des sensibilités par variation d’équité quotidienne UTC, pas des replays sans cette journée. Ne pas choisir après coup les jours à exclure. Le [test de distance](paper-atr-distance-2026-12-20.md) a également fait apparaître une nouvelle perte XRP le 5 décembre : ces exemples ne sont pas des observations indépendantes de régimes différents.

## Vérification locale

V1 : [11 tests](../../models/paper-atr-break-even.test.ts) sur les deux sens, l’égalité au seuil, les coûts, exclusions et refus, et l’équivalence au palier fixe. V2/V3 : [C and net protection twice](../../apps/agent/scripts/paper-atr-break-even.test.mjs) vérifie les 19 196 clés uniques heure/prix et les ATR contemporains, reproduit C, compare les armements et les exécutions, deux fois par variante et par moteur. Recalcul indépendant des prix d’équilibre, sorties avancées, coûts et écarts journaliers. Aucun déploiement ni changement des sources prospectives.

```sh
set -e
d=$(mktemp -d)
PAPER_ATR_BREAK_EVEN_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-atr-break-even.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-atr-break-even-2026-12-20.json
```
