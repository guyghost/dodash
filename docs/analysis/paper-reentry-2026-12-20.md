# P2.0m — Attendre une heure après un stop-loss ?

**Garder C comme référence. Retenir STOP_60 pour une vérification indépendante, sans activation.** Le délai ciblé rapporte 7,26 USD de plus, mais 86,1 % de cet écart provient d’une seule perte SOL évitée. La règle générale réduit davantage le recul maximal mais sacrifie des entrées rentables après les autres sorties.

[Audit du délai et des 109 réentrées](paper-reentry-audit-2026-12-20.md) · [Protocole](../../models/paper-reentry.md) · [Décisions, exécutions et écarts](evidence-paper-reentry-2026-12-20.json)

## Comparaison locale, capital fictif de 40 000 USD

| Attente avant décision | Gains / clôtures | Net USD | Frais USD | Exposition brute moyenne | Baisse max. | Net avec +4 pb par exécution |
|---|---:|---:|---:|---:|---:|---:|
| C : 15 min | 72/113 | 119,85 | 35,85 | 0,359 % | 0,1507 % | 66,43 |
| STOP_60 : 1 h après stop fixe | 70/108 | 127,11 | 33,65 | 0,332 % | 0,1446 % | 76,19 |
| ALL_60 : 1 h après toute sortie | 66/103 | 115,22 | 32,44 | 0,325 % | 0,1407 % | 67,03 |

Même produit, quel que soit le sens. Le délai part de l’exécution réelle de sortie. Après un stop MARKET à clôture +1 ms, la décision à la douzième bougie est encore trop tôt de 1 ms ; la treizième est admissible, soit environ 65 minutes, avant les cinq minutes d’attente de l’ordre passif. Aucun ordre refusé n’est différé automatiquement. Le stress comptable déduit 0,0004 × le volume exécuté des deux jambes sans modifier la trajectoire.

| Net USD | C | STOP_60 | ALL_60 |
|---|---:|---:|---:|
| BTC | −1,08 | +1,37 | +1,37 |
| ETH | +44,34 | +44,34 | +39,89 |
| SOL | +52,15 | +56,96 | +52,13 |
| XRP | +24,45 | +24,45 | +21,84 |

## Décomposition et robustesse

- STOP_60 écarte trois pertes (12,29 USD) et deux gains (5,03 USD). Les 108 entrées communes changent de moins d’un dixième de centime au total. Aucune nouvelle entrée. L’avantage de 6,05 % porte sur le **bénéfice**, pas sur le capital. Avec le surcoût, l’écart monte à +9,77 USD.
- ALL_60 bloque 13 décisions avec signaux actifs après la politique : dix entrées exécutées dans C, un ordre expiré et deux signaux de cassure vendeurs sans entrée correspondante. Les dix entrées écartées comprenaient 19,91 USD de gains et 15,29 USD de pertes. Les 103 entrées communes varient de −0,008 USD, aucune nouvelle. Écart net −4,63 USD, mais +0,60 USD sous stress.
- Hors meilleure date comparative (8 décembre, +6,25 USD), STOP_60 gagne encore 1,01 USD et ALL_60 perd 10,88 USD contre C. Hors du 8 au 12 décembre inclus, STOP_60 perd 1,44 USD et ALL_60 perd 14,89 USD. Il s’agit de retraits de variations quotidiennes d’équité (ouverture UTC), pas de replays interrompus. La fenêtre difficile a déjà été repérée lors du [diagnostic des stops](paper-stop-diagnostic-2026-12-20.md).
- Aucun test combiné avec les variantes de sortie. Les réentrées de SOL et XRP du 5 décembre issues de ces variantes ne démontrent pas l’efficacité du délai sur C. Ni le choix d’une heure ni la distinction par motif ne sont validés hors échantillon. Cinq cas rapides après stop fixe sur deux actifs ne justifient pas une segmentation supplémentaire par ATR.

## Vérifications

V1 : [9 tests du modèle](../../models/paper-reentry.test.ts), dont seuil à la milliseconde, ancien stop et délai de risque supérieur. V2/V3 : [C and reentry waits twice](../../apps/agent/scripts/paper-reentry.test.mjs) : 19 196 lignes par paire agent/miroir, deux passes par configuration. Rapprochement des 35 sorties fixes de C, contrôle des règlements à plat et des délais, mêmes empreintes avant/après. Vérification indépendante des entrées supprimées, sommes et sensibilités. Aucun changement du moteur actif, des archives ou des campagnes prospectives.

```sh
set -e
d=$(mktemp -d)
PAPER_REENTRY_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-reentry.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-reentry-2026-12-20.json
```
