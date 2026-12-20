# P2.0j — Faut-il exiger deux confirmations ?

**Conserver C.** La variante qui écarte les EMA dont la cassure concordante a été rejetée (`REQUIRE_SURVIVOR`) améliore le net de 4,21 USD. Un seul SHORT BTC évité le 14 décembre explique 3,73 USD (88,6 %) : la cassure avait échoué sur la position de clôture, pas sur l’ADX. Quatre transactions retirées ne suffisent pas pour adopter cette règle. La garder comme hypothèse à vérifier sur un autre échantillon, sans modifier les campagnes existantes.

[Audit des 108 paires](paper-confluence-audit-2026-12-20.md) · [Protocole](../../models/paper-confluence.md) · [Résultats et différences par entrée](evidence-paper-confluence-2026-12-20.json)

## Portefeuille historique, 40 000 USD fictifs

| Règle après filtrage | Gains / clôtures | Net USD | Frais USD | Volume exécuté USD | Exposition brute moyenne | Baisse max. | Net +4 pb de coût par exécution |
|---|---:|---:|---:|---:|---:|---:|---:|
| C | 72/113 | 119,85 | 35,85 | 133 561 | 0,3590 % | 0,151 % | 66,43 |
| ADX_AFTER | 71/110 | 120,33 | 35,05 | 130 569 | 0,3505 % | 0,151 % | 68,10 |
| REQUIRE_SURVIVOR | 71/109 | 124,06 | 34,61 | 129 326 | 0,3502 % | 0,151 % | 72,33 |
| DUAL_ONLY | 5/5 | 27,17 | 1,47 | 7 303 | 0,0088 % | 0,012 % | 24,25 |

Prix exécutés, glissement et commissions ordinaires inclus. Stress comptable : déduire 0,0004 × volume exécuté des deux jambes, sans recalcul de la trajectoire. Les quatre poches restent à 10 000 USD initialement, sans réaffectation. La faible baisse de `DUAL_ONLY` accompagne une exposition très inférieure, pas une preuve de supériorité à risque comparable.

## Écarts contre C

| Variante | Décisions omises | Communes / perdues / nouvelles | Écart net | Meilleure date comparative UTC | Écart hors cette date |
|---|---:|---:|---:|---|---:|
| ADX_AFTER | 3 | 110 / 3 / 0 | +0,48 | 9 déc. (+2,44) | −1,96 |
| REQUIRE_SURVIVOR | 4 | 109 / 4 / 0 | +4,21 | 14 déc. (+3,73) | +0,48 |
| DUAL_ONLY | 196 | 5 / 108 / 0 | −92,69 | 11 déc. (+18,92) | −111,61 |

- `ADX_AFTER` applique le seuil existant de 22 aux EMA sans cassure retenue. Les trois opérations supprimées incluent un gain SOL. `REQUIRE_SURVIVOR` supprime ces mêmes opérations et le SHORT BTC, mais laisse passer les EMA sans cassure brute. Les deux variantes modifient indirectement 11 quantités communes via le capital disponible (−0,011 USD au total), sans modifier la règle de taille.
- `DUAL_ONLY` impose les deux contributeurs. Les 196 omissions précèdent l’allocation et le veto SHORT ; ce ne sont pas 196 transactions perdues. Deux quantités communes changent : les cinq gains de C valaient 27,18 USD, contre 27,17 USD au rejeu. Les 108 autres entrées rapportaient ensemble 92,67 USD.
- Appariement par produit, direction, instant et prix exécuté, pas par taille. Sensibilité journalière : retirer le meilleur écart de variation d’équité des dates communes (bougies datées par ouverture UTC, bords partiels), pas rejouer sans ce jour. Les hypothèses proviennent du même historique court ; aucune validation hors échantillon.

## Vérification

V1 : `P2.0j V1` et `V1 — aucune combinaison` dans [les tests du modèle](../../models/paper-confluence.test.ts). V2/V3 : `C and confluence modes twice` dans [le banc isolé](../../apps/agent/scripts/paper-confluence.test.mjs), après reproduction de l’audit. Deux passes par règle, chacune avec 19 196 lignes concordantes entre agent et miroir. Identifiants clients locaux pour rattacher les exécutions ; comparaison des intentions par produit, heure, sens, quantité et contributeurs. Empreintes prospectives identiques avant/après, témoin conforme à P2.0b. Aucun paramètre actif modifié.

```sh
set -e
d=$(mktemp -d)
PAPER_CONFLUENCE_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-confluence.test.mjs
cmp "$d/result.json" docs/analysis/evidence-paper-confluence-2026-12-20.json
```
