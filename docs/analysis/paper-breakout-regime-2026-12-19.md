# P1.2 — Faut-il exiger une confirmation directionnelle pour breakout ?

**Conserver A0 sans filtre supplémentaire.** Sur l’archive descriptive, le filtre réduit le gain net de 18,09 USD (−26,52 %) pour un recul maximal réduit de seulement 0,0042 point de pourcentage. Il économise 2,00 USD de frais, déjà déduits du résultat. Le gain moyen par clôture et le profit factor diminuent également.

[Protocole](../../models/paper-breakout-regime.md) · [Résultats et empreintes](evidence-paper-breakout-regime-2026-12-19.json) · [Témoin P1.1](paper-breakout-comparison-2026-12-19.md)

| Portefeuille de 40 000 USD | A0 (`OFF`) | `DIRECTIONAL` |
|---|---:|---:|
| PnL net réalisé | +68,21 USD | +50,12 USD |
| Rendement | +0,171 % | +0,125 % |
| Frais | 56,13 USD | 54,12 USD |
| Clôtures / gagnantes | 162 / 92 | 156 / 88 |
| Taux de réussite | 56,79 % | 56,41 % |
| Gain moyen par clôture | 0,42 USD | 0,32 USD |
| Profit factor | 1,247 | 1,185 |
| Recul maximal | 0,1804 % | 0,1762 % |
| Exposition brute moyenne / capital initial | 0,470 % | 0,449 % |
| Notionnel échangé / capital initial | 5,04× | 4,82× |
| Sharpe annualisé CALENDAR_365 | 4,52 | 3,38 |

| Actif | Achats écartés | Ventes écartées | Net A0 (USD) | Net filtré (USD) |
|---|---:|---:|---:|---:|
| BTC | 1 | 2 | +9,20 | +4,01 |
| ETH | 1 | 2 | +13,33 | +3,68 |
| SOL | 1 | 1 | +23,45 | +17,16 |
| XRP | 1 | 2 | +22,23 | +25,26 |

Premier changement le **1er décembre 2026 à 20:40 UTC** sur ETH : à signaux bruts identiques, la vente LIMIT de 0,33915 ETH à 1 683,90 USD, admise par A0, devient une absence d’ordre. Les 11 exclusions sont des entrées écartées avant allocation, et non 11 transactions exécutées en moins. Leurs effets sur les positions et les décisions suivantes expliquent pourquoi l’écart global ne peut pas être attribué aux seuls ordres supprimés. Écarts calculés avant arrondi.

## Portée et contrôles

Archive Hyperliquid 5 minutes du 28 novembre au 15 décembre 2026, 200 bougies d’échauffement puis 4 799 décisions par actif. Mêmes stratégies, coûts, protections et limites. Seules les entrées breakout à plat déjà retenues doivent en plus confirmer la tendance. L’archive est connue ; ni le Sharpe annualisé sur cette courte période ni l’amélioration isolée de XRP ne justifient une activation. Aucun accès aux données prospectives P1.1b. Toute confirmation indépendante nécessiterait une autre fenêtre réservée à l’avance.

- V1 et V2 : [seuils, données absentes, confluence, tailles et positions](../../models/paper-breakout-regime.test.ts), [réduction de l’agent](../../apps/agent/test/interpreter.test.ts) et [sorties et stops prioritaires longs et courts](../../packages/backtest/test/parity-replay.test.ts).
- V3 : [comparatif répété](../../apps/agent/scripts/paper-breakout-regime.test.mjs). Agent et miroir indépendants : `MATCH` sur 19 196 clés par configuration, exclusions identiques et empreintes reproduites au second passage de chaque moteur. Le témoin A0 retrouve P1.1 ; la comparaison complète P1.1 a aussi été reproduite à l’octet près.

## Reproduction hors ligne

Depuis la racine, avec les sources du commit `cb9292a` et les dépendances de P1.1 :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_REGIME_REPORT="$out/report.json" pnpm --filter @dodash/agent test scripts/paper-breakout-regime.test.mjs
# Le banc a évolué et P1.7b modifie les sources du miroir, pas les traces.
node - "$out/report.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-breakout-regime-2026-12-19.json');
for (const r of [current, frozen]) for (const k of ['agent', 'replay', 'analysis']) delete r.versions[k];
assert.deepEqual(current, frozen);
JS
```
