# P1.5a — Seuil de rentabilité après frais en cinq minutes

**Conserver A0 sans le palier supplémentaire.** Le gain net augmente de 1,9345 USD sur 40 000 USD de capital, dont 1,9297 USD sur une seule sortie XRP. Aucune perte ne devient un gain ou une sortie à zéro. Le recul maximal est pratiquement inchangé. Cette fenêtre déjà analysée ne fournit pas de preuve indépendante.

[Résultats et événements](evidence-paper-break-even-2026-12-19.json) · [Protocole](../../models/paper-break-even.md) · [Diagnostic des sorties](p7-limits-and-exits-2026-12-19.md) · [Témoin A0](paper-breakout-comparison-2026-12-19.md)

| Portefeuille synchronisé | A0 sans palier | `NET_AT_CLOSE` |
|---|---:|---:|
| PnL net réalisé | +68,21 USD | +70,14 USD |
| Rendement | +0,1705 % | +0,1754 % |
| Positions clôturées / gagnantes | 162 / 92 | 162 / 92 |
| Profit factor | 1,247 | 1,255 |
| Frais | 56,1257 USD | 56,1249 USD |
| Exposition brute moyenne / capital initial | 0,4696 % | 0,4686 % |
| Recul maximal | 0,180377 % | 0,180369 % |

| Direction | Gagnantes / perdantes | Gains cumulés A0 → variante (USD) | Pertes cumulées A0 → variante (USD) | Net A0 → variante (USD) |
|---|---:|---:|---:|---:|
| LONG | 49 / 31 | 202,98 → 202,98 | −115,77 → −115,77 | +87,21 → +87,21 |
| SHORT | 43 / 39 | 141,82 → 141,82 | −160,81 → −158,88 | −19,00 → −17,06 |

Montants arrondis séparément. Les gains et pertes sont nets des frais. BTC, ETH et SOL gardent les mêmes résultats ; XRP passe de +22,23 à +24,16 USD.

## Ce que le palier a changé

À partir d’une clôture favorable de 45 pb par rapport à la base du broker, la variante ne resserre le stop que pour la bougie suivante, sans réécrire un ordre en attente ni desserrer la protection existante. Elle inclut le glissement MARKET (2 pb) et les frais de sortie (6 pb), sans refacturer l’entrée. Les 25 pertes avec gain intermédiaire de P1.4 étaient une observation rétrospective, pas 25 déclenchements attendus.

- **15 positions resserrées** (4 LONG, 11 SHORT). Première : ETH SHORT le 30 novembre 2026 à 13:55 UTC, stop abaissé de 1 660,7974 à 1 651,2136 USD.
- **Une seule sortie avancée**, aucune gagnante écourtée. XRP SHORT ouvert le 30 novembre à 17:55 UTC, palier armé à 20:30. À 20:40, la variante rachète au MARKET à 0,927926 au lieu d’attendre 21:10 et 0,933447. Le stop théorique à 0,925946 n’est pas un prix d’exécution garanti : perte de 0,63 au lieu de 2,56 USD.
- **156 entrées strictement identiques** par produit, clôture, quantité signée et prix moyen. Les six autres, toutes sur XRP, ont les mêmes horaires, prix d’entrée et de sortie et directions, mais des quantités différentes après la première divergence. Leur contribution nette est de +0,0048 USD. Aucun remplacement d’une entrée par une autre.

## Vérification et reproduction

Archive descriptive Hyperliquid du 28 novembre au 15 décembre 2026. Deux livres par configuration, agent local et miroir, indépendants. `MATCH` sur 19 196 clés dans chaque configuration ; événements et empreintes des répétitions identiques. Le témoin reproduit A0. Aucune activation, reprise durable du mode expérimental ou utilisation de la fenêtre prospective P1.1b.

- [V1/V2 — modèle](../../models/paper-break-even.test.ts) : seuils et identité de position, chronologie, protection existante, clôture et réouverture.
- [V2 — rejeu](../../packages/backtest/test/parity-replay.test.ts) : mèche antérieure, gap et prix MARKET, ancre passive et annulation prioritaire dans les deux directions.
- [V1/V3 — broker et comparaison](../../apps/agent/scripts/paper-break-even.test.mjs) : équilibre théorique avec et sans coûts, comparaison des deux moteurs, rapprochement du PnL par entrée.

Depuis la racine avec les sources `23d5f19` :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_BREAK_EVEN_REPORT="$out/report.json" pnpm --filter @dodash/agent test scripts/paper-break-even.test.mjs
# Le banc a évolué et P1.7b modifie les sources du miroir, pas les traces.
node - "$out/report.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-break-even-2026-12-19.json');
// P1.7c extrait la configuration commune. Vérifier sa nouvelle empreinte avant de comparer les données.
assert.equal(current.versions.agent, 'ce6b38417c6b87a6d5081edc4a402b17cd74423a16177d221d177e8314de9d53');
for (const r of [current, frozen]) delete r.versions.agent;
for (const r of [current, frozen]) for (const k of ['replay', 'analysis']) delete r.versions[k];
assert.deepEqual(current, frozen);
JS
```
