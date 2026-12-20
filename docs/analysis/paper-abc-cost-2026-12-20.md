# P1.8 — Sensibilité aux coûts à exécutions constantes, 20 décembre 2026

Décembre uniquement, 40 000 USD par portefeuille, 19 196 observations par bras. Sources : [A/B](evidence-paper-short-entry-2026-12-19.json), [B/C](evidence-paper-atr-trailing-2026-12-19.json). Les deux références B sont identiques. Le [calcul du turnover](../../apps/agent/scripts/breakout-stats.mjs) additionne prix × quantité de toutes les exécutions, entrées et sorties, puis divise par le capital initial. Contrôle : le notionnel agrégé rejoint la somme des quatre actifs à moins de 0,000001 USD.

Stress comptable : net ajusté = `portfolio.pnl − surcoût_pb × portfolio.turnover × portfolio.capital / 10000`. Le net initial comprend déjà frais et glissement ; pas de double déduction. Seuil de rentabilité additionnel = net initial × 10 000 / notionnel. USD, arrondi uniquement pour affichage.

| Bras | Notionnel | Net initial | +2 pb | +4 pb | +6 pb | +8 pb | +10 pb | Seuil |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A témoin | 201 629,53 | 68,21 | 27,88 | −12,44 | −52,77 | −93,09 | −133,42 | 3,38 pb |
| B veto SHORT breakout seul | 137 205,43 | 97,00 | 69,56 | 42,12 | 14,68 | −12,76 | −40,20 | 7,07 pb |
| C même veto + suivi ATR | 133 561,15 | 119,85 | 93,14 | 66,43 | 39,72 | 13,00 | −13,71 | 8,97 pb |

À +4 pb, C : BTC −16,09 ; ETH +27,83 ; SOL +40,27 ; XRP +14,43. Le bénéfice repose surtout sur SOL et ETH. Conserver les quatre actifs : aucune sélection a posteriori. B réduit le volume traité par rapport à A ; C améliore le net de B sans augmenter ce volume.

Ce diagnostic ne rejoue ni le risque, ni les ordres, ni les changements de trajectoire dus à d’autres prix. Il ne valide pas la rentabilité future. Conserver A/B/C et les [critères indépendants de janvier](paper-abc-holdout-2026-12-19.md) sans modification. Étape suivante : comparer ces sensibilités à un rejeu complet sous coûts dégradés, séparé du témoin gelé.
