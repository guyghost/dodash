# P1.1 — Faut-il retirer breakout du paper 5 minutes ?

**Conserver la référence pour le moment.** Sans `breakout`, le portefeuille gagne 24,30 USD de moins malgré 38,14 USD de frais économisés. Il subit un recul maximal inférieur de 58,45 %, mais son exposition moyenne baisse de 70,01 %. Le bénéfice par position augmente ; cela ne démontre pas qu’une hausse de taille compenserait les occasions perdues.

[Résultats détaillés](evidence-paper-breakout-comparison-2026-12-19.json) · [Bras figés A0](../../models/paper-optimization-campaign.md) · [Parité du miroir](paper-replay-prior-stop-2026-12-19.md).

| Portefeuille synchronisé | Référence A0 | Sans breakout |
|---|---:|---:|
| Capital initial | 40 000 USD | 40 000 USD |
| PnL net, entièrement réalisé | +68,21 USD | +43,91 USD |
| Rendement | +0,171 % | +0,110 % |
| Frais déjà déduits | 56,13 USD | 17,99 USD |
| Positions clôturées / gagnantes | 162 / 92 | 62 / 39 |
| Taux de réussite | 56,79 % | 62,90 % |
| Gain net moyen par clôture | 0,42 USD | 0,71 USD |
| Profit factor | 1,25 | 1,62 |
| Recul maximal depuis un sommet | 0,1804 % | 0,0749 % |
| Exposition brute moyenne / capital initial | 0,470 % | 0,141 % |
| Notionnel exécuté aller et retour / capital initial | 5,04× | 1,51× |
| Limites exécutées / expirées / annulées | 203 / 13 / 22 | 74 / 10 / 7 |
| Part des limites exécutées | 85,29 % | 81,32 % |
| Sharpe CALENDAR_365, 4 799 variations | 4,52 | 5,42 |

| Net par poche en USD | Référence | Sans breakout | Différence hors arrondis |
|---|---:|---:|---:|
| BTC | +9,20 | +0,10 | −9,11 |
| ETH | +13,33 | +28,55 | +15,22 |
| SOL | +23,45 | +16,43 | −7,01 |
| XRP | +22,23 | −1,18 | −23,40 |

ETH est la seule poche améliorée en PnL. Choisir maintenant une exception ETH sur ces mêmes observations introduirait un biais de sélection. L’écart entre les portefeuilles inclut les effets sur les sorties, les délais et les occasions suivantes ; ce n’est pas une attribution comptable aux seuls ordres de breakout.

## Portée et contrôles

Données Hyperliquid du 28 novembre au 15 décembre 2026, cinq minutes, 200 bougies initiales sans ordre. Même capital et mêmes coûts (maker 1, taker 6, glissement MARKET 2 points de base), mêmes indicateurs, politiques, protections, limites et ordre des poches. Seul le registre change : `ema-cross` et `rsi-reversion` conservent leurs réglages. Chaque bras est rejoué depuis zéro par l’interpréteur paper local et le backtest miroir `STOP_FIRST`. Les deux bras obtiennent `MATCH` sur 19 196 clés chacun. Les empreintes du témoin retrouvent P0.6f. Les deux passages complets produisent des JSON identiques.

Chaque courbe additionne les quatre valorisations après la même clôture. Les deux bras finissent à plat sans ordre en attente. Les frais sont déjà inclus dans le réalisé. Le script vérifie les quantités et refuse de généraliser ce calcul à des sorties partielles ou à une fin ouverte. Le benchmark équipondéré acheté après échauffement avec frais et glissement d’entrée perd 7 700,74 USD (−19,25 %). Son exposition est très différente. Le Sharpe annualisé sur moins de 17 jours de décisions ne permet pas une projection fiable.

Ces données ont déjà servi le [15 décembre](paper-optimization-2026-12-15.md). Les montants diffèrent du rejeu historique car les conventions d’exécution ont changé. Aucun résultat hors échantillon, aucune hausse de risque ou activation.

## Reproduction locale

Depuis la racine, même environnement que P0.6f, script `80b40bf` :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_BREAKOUT_REPORT="$out/report.json" pnpm --filter @dodash/agent test scripts/paper-breakout-comparison.test.mjs
cmp docs/analysis/evidence-paper-breakout-comparison-2026-12-19.json "$out/report.json"
```
