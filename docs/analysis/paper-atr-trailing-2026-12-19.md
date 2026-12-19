# P1.5g — Suivi adaptatif ATR sur le filtre ciblé

**Candidat à tester hors échantillon, sans activation.** Le gain de 22,85 USD par rapport au filtre seul provient pour 18,21 USD de trois entrées LONG absentes (79,68 %). Pour les 113 entrées communes, le gain n’est que de 4,64 USD. Le recul maximal ne diminue pas.

[Preuves](evidence-paper-atr-trailing-2026-12-19.json) · [Politique existante](../../models/paper-signal-policy.md) · [Revue](../../models/paper-signal-policy.review.md) · [Filtre témoin](paper-short-entry-2026-12-19.md).

## Ce qui change

Le banc active seulement `atrAdaptiveTrailing` via `resolveEffectivePaperProtectionOptions` dans les deux moteurs. Il ne change ni la confiance des signaux, ni les règles d’entrée, ni les seuils de sortie sur signal (`atrAdaptiveMode` reste désactivé). Aucun break-even ni [rejeu temporel](paper-time-exit-2026-12-19.md) dans ce bras. Quatre poches de 10 000 USD, bougies de cinq minutes sur la même archive du 15 décembre.

La distance du stop de référence utilise déjà l’ATR. L’option adapte aussi les seuils d’activation (maximum de 60 pb et 1,8 ATR, puis 90 pb et 2,7 ATR), les gains minimaux protégés (22 pb ou 0,5 ATR, puis 55 pb ou 1,35 ATR, au plus élevé) et le seuil de stagnation (maximum de 38 pb et 1,1 ATR). L’ATR est rapporté au prix de revient. Multiplicateurs existants, sans recherche de paramètres. Premier écart de stop : ETH le 30 novembre à 02:45 UTC, 1 668,70 contre 1 667,23 USD, signaux identiques et aucun ordre à ce pas.

## Résultats historiques

| Mesure | Filtre seul | Filtre + suivi ATR |
|---|---:|---:|
| Net réalisé (USD) | +97,00 | +119,85 |
| Rendement | 0,243 % | 0,300 % |
| Gagnantes / clôturées | 71 / 116 | 72 / 113 |
| Taux de réussite | 61,21 % | 63,72 % |
| Profit factor | 1,623 | 1,839 |
| Net moyen (USD) | 0,84 | 1,06 |
| Frais (USD) | 38,39 | 35,85 |
| Recul maximal | 0,1501 % | 0,1507 % |
| Exposition brute moyenne | 0,3542 % | 0,3590 % |
| BTC (USD) | −1,40 | −1,08 |
| ETH (USD) | +35,67 | +44,34 |
| SOL (USD) | +36,89 | +52,15 |
| XRP (USD) | +25,84 | +24,45 |

L’amélioration nette (+23,56 % du bénéfice, soit +0,057 point de rendement) combine 20,30 USD avant commissions et 2,55 USD de commissions économisées. Les 78 LONG communs perdent 2,51 USD **par rapport au témoin** et les 35 SHORT communs gagnent 7,15 USD de plus. Aucune nouvelle entrée. Les trois LONG absents totalisaient −18,21 USD dans le témoin. La chronologie change : il ne s’agit pas d’un signal permettant d’éviter ces pertes à l’avance.

Sur les 113 entrées communes (produit, instant, prix et sens), 11 sorties changent : six améliorations et cinq dégradations, net +4,61 USD ; douze autres positions changent seulement de taille (+0,03 USD). Deux pertes deviennent des gains, mais un LONG XRP passe de +1,33 à −6,49 USD. Les arrondis sont indépendants.

## Vérification et suite

[Test du banc](../../apps/agent/scripts/paper-breakout-short.test.mjs) : témoin P1.5d identique, 19 196 observations MATCH par bras et répétition des deux moteurs. [Tests du modèle](../../models/paper-position-protection.test.ts) : activation et monotonie du stop. Les conclusions restent exploratoires : plusieurs variantes sur environ 17 jours, faible nombre d’écarts déterminants. Comparer A0, filtre seul et filtre + ATR sur une fenêtre distincte réservée avant observation. Ne pas modifier [P1.1b](paper-breakout-holdout-2026-12-19.md).

```sh
d=$(mktemp -d)
PAPER_ATR_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-breakout-short.test.mjs
# Le banc a évolué (analysis) et P1.7b modifie les sources du miroir (replay), pas les traces.
node - "$d/result.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-atr-trailing-2026-12-19.json');
// P1.7c extrait la configuration commune. Vérifier sa nouvelle empreinte avant de comparer les données.
assert.equal(current.versions.agent, '33ee78264f6c7d6694af5f7197ffd5d7c1c6ee78545c55240031c35023402a11');
for (const r of [current, frozen]) delete r.versions.agent;
for (const r of [current, frozen]) { delete r.versions.analysis; delete r.versions.replay; }
assert.deepEqual(current, frozen);
JS
```
