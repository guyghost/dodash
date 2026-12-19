# P1.5f — Faut-il quitter les positions déficitaires après 15 minutes ?

**Non sur cette archive.** Les cinq nouvelles entrées rapportent ensemble 2,81 USD, mais le résultat du portefeuille baisse de 37,33 USD (−38,48 % du bénéfice). Le recul maximal baisse de 11,63 % avec une exposition moyenne réduite de 52,95 %. L’essai ne mesure donc pas le risque à exposition égale.

[Preuves](evidence-paper-time-exit-2026-12-19.json) · [Modèle](../../models/paper-time-exit.md) · [Revue](../../models/paper-time-exit.review.md) · [Estimation préalable](paper-combined-2026-12-19.md).

## Comparaison à capital initial identique (40 000 USD)

| Mesure | Filtre ciblé | Filtre + sortie à 15 min |
|---|---:|---:|
| Net réalisé (USD) | +97,00 | +59,67 |
| LONG / SHORT (USD) | +88,94 / +8,06 | +41,31 / +18,36 |
| Gagnantes / clôturées | 71 / 116 | 53 / 121 |
| Taux de réussite | 61,21 % | 43,80 % |
| Profit factor | 1,623 | 1,478 |
| Commissions (USD) | 38,39 | 43,00 |
| Recul maximal | 0,1501 % | 0,1327 % |
| Exposition brute moyenne | 0,3542 % | 0,1666 % |

Archive du 15 décembre, quatre actifs, sans break-even. Les deux bras écartent les ouvertures SHORT de breakout seul. Le candidat propose une réduction MARKET intégrale uniquement si la liquidation nette est strictement déficitaire à la troisième clôture cinq minutes après l’exécution, sans sortie ordinaire ni ordre en attente. Aucune relance. Les limites sont réglées avant la décision ; le stop prioritaire conserve son circuit. La première divergence est un LONG SOL le 29 novembre à 05:30 UTC : −0,87 USD au lieu de +2,74 USD.

## Décomposition du net

- 51 propositions, toutes exécutées (42 LONG, 9 SHORT), aucun refus. 50 concernent des entrées communes et une concerne une nouvelle entrée ETH.
- Les 116 entrées du témoin se retrouvent par produit, sens, heure et prix. Sur les 50 sorties modifiées, 21 gains deviennent des pertes (écart −96,49 USD). Parmi 29 pertes, 24 diminuent et 5 augmentent (écart total +56,37 USD). Aucune ne devient gagnante.
- L’écart sur ces 50 positions vaut −40,12585 USD. Sur 17 autres positions, la taille change sans modification du prix ou de l’heure de sortie (−0,01640 USD). Cinq LONG supplémentaires ajoutent +2,81242 USD. Total : −37,32983 USD. Les commissions sont déjà incluses.
- L’amélioration des SHORT sur neuf clôtures temporelles ne valide pas une règle réservée à cette direction. Il s’agit de la même fenêtre descriptive que celle utilisée pour concevoir le test.

## Vérification

V1 et V2 : [tests du modèle](../../models/paper-time-exit.test.ts) pour échéance, seuil, coût, sens, données invalides, priorités et réouverture. V2/V3 : [banc de simulation](../../apps/agent/scripts/paper-breakout-short.test.mjs), contrôle de l’allocation ordinaire, règlements passifs, âge depuis le fill, réduction intégrale, exécution au réveil et résultat après frais. Témoin identique à P1.5d, 19 196 lignes MATCH par configuration et répétition des ordres et propositions dans chaque moteur. Aucun changement de campagne et aucune donnée prospective.

```sh
d=$(mktemp -d)
PAPER_TIME_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-breakout-short.test.mjs
# Le banc a évolué (analysis) et P1.7b modifie les sources du miroir (replay), pas les traces.
node - "$d/result.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-time-exit-2026-12-19.json');
// P1.7c extrait la configuration commune. Vérifier sa nouvelle empreinte avant de comparer les données.
assert.equal(current.versions.agent, '33ee78264f6c7d6694af5f7197ffd5d7c1c6ee78545c55240031c35023402a11');
for (const r of [current, frozen]) delete r.versions.agent;
for (const r of [current, frozen]) { delete r.versions.analysis; delete r.versions.replay; }
assert.deepEqual(current, frozen);
JS
```
