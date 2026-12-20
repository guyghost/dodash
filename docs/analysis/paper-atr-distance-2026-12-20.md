# P2.0k — Faut-il rapprocher le stop suiveur ?

**Garder C (1,25 puis 1 ATR).** Les deux modifications dégradent le net global, même avec des coûts supplémentaires. Le suivi serré améliore les entrées communes mais libère une nouvelle entrée perdante. Le classement dépend fortement de XRP et ne démontre pas un optimum.

[Diagnostic des gains conservés](paper-atr-capture-2026-12-20.md) · [Protocole](../../models/paper-atr-distance.md) · [Preuves, stops et transactions](evidence-paper-atr-distance-2026-12-20.json)

## Rejeu complet, quatre poches de 10 000 USD fictifs

| Distance ATR palier 1 / 2 | Gains / clôtures | Net USD | Frais USD | Exposition brute moyenne | Baisse max. | Net si +4 pb par exécution |
|---|---:|---:|---:|---:|---:|---:|
| C 1,25 / 1,00 | 72/113 | 119,85 | 35,85 | 0,359 % | 0,15071 % | 66,43 |
| TIGHT 1,00 / 0,80 | 72/114 | 117,87 | 37,15 | 0,353 % | 0,15073 % | 63,85 |
| WIDE 1,50 / 1,20 | 70/113 | 114,24 | 35,33 | 0,367 % | 0,15073 % | 60,82 |

Le changement de ±20 % ne vise que les coefficients ATR. Les distances restent au moins égales à 0,32 % puis 0,25 % de l’extrême. Seuils d’activation, planchers de gain, cible et stop initial inchangés. Ce n’est donc pas ±20 % sur chaque prix de stop. Le stress déduit 0,0004 × volume des deux jambes sans recalculer les ordres.

| Net USD | C | TIGHT | WIDE |
|---|---:|---:|---:|
| BTC | −1,08 | +2,77 | −1,93 |
| ETH | +44,34 | +46,00 | +44,29 |
| SOL | +52,15 | +52,09 | +53,91 |
| XRP | +24,45 | +17,00 | +17,98 |

## Ce qui explique les écarts

- **TIGHT : −1,98 USD.** Sur les 113 entrées communes, +4,51 USD dont +3,85 sur un LONG BTC. Le 5 décembre à 22:10 UTC une nouvelle entrée LONG XRP à 0,7448 coûte 6,49 USD. Dans C, la position du 5 à 20:25 est encore ouverte à la décision de 22:05 et ne se ferme qu’à 22:10:00,001. Aucune entrée perdue. Hors meilleure date comparative (9 décembre), écart de −5,84 USD.
- **WIDE : −5,61 USD.** Même ensemble de 113 entrées. Deux LONG XRP expliquent −3,26 et −2,83 USD, partiellement compensés notamment par un LONG SOL (+2,29). Hors meilleure date comparative (5 décembre), écart de −6,14 USD.
- Appariement par actif, sens, heure et prix exécuté. Les quantités ultérieures peuvent varier. La sensibilité retire la meilleure différence journalière d’équité (ouverture UTC des bougies), sans simuler une interruption. Pas de sélection par actif sur ces seules observations ni d’exclusion a posteriori de la réentrée.

## Vérifications et reproduction

V1 : [14 tests](../../models/paper-atr-distance.test.ts) du témoin, des refus, des deux paliers, des planchers et des protections initiales et acquises LONG/SHORT. V2/V3 : [C and ATR distances twice](../../apps/agent/scripts/paper-atr-distance.test.mjs), deux passes par configuration, 19 196 lignes concordantes par paire agent/miroir. Vérification du témoin P2.0b, des changements réels de stop, de la monotonie des protections, des empreintes et des bilans. Recalcul indépendant des écarts, frais supplémentaires et dates. Aucun déploiement ou accès prospectif.

```sh
set -e
d=$(mktemp -d)
PAPER_ATR_DISTANCE_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-atr-distance.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-atr-distance-2026-12-20.json
```
