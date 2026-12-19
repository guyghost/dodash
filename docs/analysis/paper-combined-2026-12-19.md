# P1.5e / P1.5f — Break-even sur filtre ciblé et diagnostic à 15 minutes

**Garder le filtre seul comme candidat à valider, sans le déployer.** Le break-even ajoute 1,93 USD, dont 99,91 % sur un seul SHORT XRP déjà identifié dans [P1.5a](paper-break-even-2026-12-19.md). Ce n’est pas une confirmation indépendante. Une clôture systématique à 15 minutes présente un coût potentiel important pour les positions qui se reprennent.

[Mesures et observations](evidence-paper-combined-2026-12-19.json) · [Modèle](../../models/paper-short-entry.md) · [Revue](../../models/paper-short-entry.review.md) · [Référence filtrée](paper-short-entry-2026-12-19.md).

## P1.5e — Rejeux complets

Même archive du 15 décembre, quatre actifs, 40 000 USD, cinq minutes. Seule différence : après une clôture favorable de 45 pb, reporter à la bougie suivante le seuil théorique net de frais et glissement, sans relâcher un stop plus strict ni réécrire un ordre en attente. Les deux configurations écartent 60 propositions d’ouverture SHORT par breakout seul.

| Mesure | Filtre seul | Avec break-even |
|---|---:|---:|
| Net réalisé (USD) | +97,00 | +98,93 |
| LONG / SHORT (USD) | +88,94 / +8,06 | +88,94 / +9,99 |
| Gagnantes / clôturées | 71 / 116 | 71 / 116 |
| Profit factor | 1,623 | 1,643 |
| Commissions (USD) | 38,39 | 38,39 |
| Recul maximal | 0,15011 % | 0,15010 % |
| Exposition brute moyenne | 0,3542 % | 0,3532 % |

13 resserrements (4 LONG, 9 SHORT). Les 116 entrées correspondent par produit, sens, instant et prix d’exécution. Seule sortie modifiée : XRP le 30 novembre, entrée à 17:55 UTC, clôture à 20:40 au lieu de 21:10, perte de 0,63 au lieu de 2,56 USD. Quatre LONG XRP ultérieurs de taille différente gardent leur prix et instant de sortie, pour +0,0017 USD au total. Hors cet unique enchaînement, aucun bénéfice supplémentaire observé.

## P1.5f — Estimation à trajectoire fixe, pas un rejeu de stratégie

Sur le filtre **sans** break-even, 79 positions restent ouvertes sans ordre en attente après traitement de la clôture exactement 15 minutes après leur exécution. Copie du portefeuille liquidée au prix de clôture via le broker MARKET à +1 ms, commissions et glissement inclus. Comparaison avec le résultat réellement simulé des mêmes positions. Les autres positions ne sont pas comptées. Les lignes se recouvrent ; les écarts sont calculés avant arrondi.

| Groupe | Nombre | Net final observé | Net si clôture à 15 min | Écart USD |
|---|---:|---:|---:|---:|
| Toutes éligibles | 79 | +23,53 | −34,84 | −58,37 |
| Dont déficitaires à 15 min | 50 | −30,81 | −70,94 | −40,13 |
| Dont LONG déficitaires | 41 | −11,44 | −61,86 | −50,42 |
| Dont SHORT déficitaires | 9 | −19,37 | −9,08 | +10,30 |

Parmi les 50 positions déficitaires, 21 finissent gagnantes : +72,67 USD au lieu de −23,82. Sur les 29 pertes finales, sortir plus tôt aurait réduit la perte totale de 56,37 USD, insuffisant pour compenser les reprises sacrifiées. Les neuf SHORT ne justifient pas une exception choisie après coup. Une nouvelle simulation serait nécessaire pour mesurer les occasions ultérieures, réservations et tailles modifiées. Ne pas assimiler ces écarts à un changement de PnL du portefeuille.

## Reproduction

[V4/V5](../../apps/agent/scripts/paper-breakout-short.test.mjs) : 19 196 observations MATCH par configuration, deux exécutions par moteur et par configuration, empreintes et événements stables, rapprochement des sorties et vérification de l’échéance. Les trois configurations P1.5c/d ont également été rejouées à l’identique hors empreinte du script d’analyse. Aucun accès à la fenêtre prospective.

```sh
d=$(mktemp -d)
PAPER_COMBINED_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-breakout-short.test.mjs
# Le banc a évolué (analysis) et P1.7b modifie les sources du miroir (replay), pas les traces.
node - "$d/result.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-combined-2026-12-19.json');
// P1.7c extrait la configuration commune. Vérifier sa nouvelle empreinte avant de comparer les données.
assert.equal(current.versions.agent, '33ee78264f6c7d6694af5f7197ffd5d7c1c6ee78545c55240031c35023402a11');
for (const r of [current, frozen]) delete r.versions.agent;
for (const r of [current, frozen]) { delete r.versions.analysis; delete r.versions.replay; }
assert.deepEqual(current, frozen);
JS
```
