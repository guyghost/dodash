# P2.0n — Le dimensionnement net protège-t-il le budget réel ?

**Garder C comme référence, sans augmenter les plafonds.** Intégrer les coûts corrige le dépassement théorique, pas le risque d’exécuter au-delà du stop. Ajouter une marge d’un ATR réduit les pertes extrêmes, mais coûte 30,9 % du bénéfice pour une réduction relative de 6,3 % du recul maximal. Si la priorité est un plafond théorique frais inclus, seul C échoue à cet objectif ; aucune variante ne garantit la perte réalisée.

[Exposition, rendement et corrélations](paper-risk-allocation-audit-2026-12-20.md) · [Protocole](../../models/paper-risk-allocation.md) · [Preuves par position](evidence-paper-risk-allocation-2026-12-20.json)

## Simulation locale, 40 000 USD fictifs

| Mesure | C | NET_STOP | NET_BUFFER |
|---|---:|---:|---:|
| Bénéfice net USD | 119,85 | 115,02 | 82,77 |
| Commissions USD | 35,85 | 35,50 | 31,68 |
| Notionnel cumulé des ouvertures USD | 66 727,81 | 65 797,85 | 57 671,05 |
| Net / notionnel des ouvertures (pb) | 17,96 | 17,48 | 14,35 |
| Exposition brute moyenne | 0,359 % | 0,356 % | 0,318 % |
| Baisse maximale | 0,1507 % | 0,1495 % | 0,1412 % |
| Risque théorique au stop de base > budget | 21 | 0 | 0 |
| Risque théorique à un ATR au-delà > budget | 53 | 53 | 0 |
| Pertes réalisées > budget | 5 | 5 | 3 |
| Pire résultat individuel USD | −8,16 | −8,16 | −7,54 |
| Net avec surcoût de 4 pb par exécution USD | 66,43 | 62,34 | 36,61 |

Les trois configurations ont 121 ordres d’ouverture et les mêmes 113 entrées exécutées, dont 72 gagnantes. Aucune entrée nouvelle ou perdue. NET_STOP réduit 21 quantités et NET_BUFFER 53 ; aucune n’augmente sur cette archive. Le modèle considère le sens le plus coûteux avant l’allocation. La marge est réservée au calcul de taille et ne déplace pas le stop. Le stress de frais est comptable : net moins 0,0004 × volume des deux jambes, sans recalcul des ordres.

## Pourquoi les pertes réelles dépassent-elles le budget ?

Les cinq cas sont des LONG clôturés par stop fixe. Le [MARKET au réveil](../../models/paper-market-execution.ts) ne garantit pas le niveau du stop. Les prix exécutés se situent de 2,77 à 59,93 pb sous le stop de base, écart rapporté au prix d’entrée et glissement inclus. Sur quatre de ces cinq cas, la perte estimée au stop était déjà inférieure au budget avant tout changement de taille.

| Date de sortie UTC | Actif | Risque au stop dans C | Perte C | Perte NET_STOP | Perte NET_BUFFER |
|---|---|---:|---:|---:|---:|
| 4 déc. | SOL | 4,90 | 8,16 | 8,16 | 6,64 |
| 7 déc. | XRP | 6,44 | 6,49 | 6,05 | 3,98 |
| 8 déc. | SOL | 5,43 | 6,25 | 6,25 | 4,80 |
| 9 déc. | XRP | 4,17 | 7,80 | 7,80 | 7,54 |
| 10 déc. | BTC | 4,24 | 7,74 | 7,74 | 7,49 |

Montants absolus en USD. Le budget varie autour de 6 USD avec l’équité de chaque poche. Appariement par actif, sens, heure et prix d’entrée, puis rapprochement avec les [motifs de sortie](evidence-paper-exit-cost-2026-12-20.json) et les prix du [témoin](evidence-paper-asset-entry-2026-12-20.json).

## Sensibilité

NET_STOP réduit les pertes cumulées de 0,91 USD mais les gains de 5,75 USD ; NET_BUFFER réduit les pertes de 12,90 USD et les gains de 49,98 USD. Les deux variantes rapportent moins sur chacun des quatre actifs. Hors meilleure date comparative (11 décembre), écarts de −5,31 et −40,31 USD contre C ; hors pire date (5 décembre), −2,90 et −21,48 USD. Retrait des variations quotidiennes d’équité selon l’ouverture UTC, pas un rejeu sans ces jours. Cette archive réutilisée n’établit pas la robustesse future de C. Les cas de pertes supérieures au budget justifient une analyse du franchissement des stops, sans présumer qu’une exécution au niveau idéal était disponible.

## Vérification

V1 : [tests du modèle](../../models/paper-risk-allocation.test.ts) pour coûts, sens, budgets, restrictions et entrées invalides. V2/V3 : [C and risk budgets twice](../../apps/agent/scripts/paper-risk-allocation.test.mjs), deux passes agent/miroir par configuration, 19 196 observations concordantes par paire ; témoin et empreintes contrôlés, risques recalculés sur chaque ordre passif, quantités et résultat net réconciliés à la sortie. Aucune modification des plafonds déployables ni des campagnes prospectives.

```sh
set -e
d=$(mktemp -d)
PAPER_RISK_ALLOCATION_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-risk-allocation.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-risk-allocation-2026-12-20.json
```
