# P1.5c/d — Comparaison des configurations SHORT en cinq minutes

**Candidat à confirmer : exclure uniquement les ouvertures SHORT dont breakout est l’unique contributeur.** Le gain net supplémentaire est de 28,79 USD sur 40 000 USD, soit 0,072 point de rendement. LONG-only limite davantage le recul, mais gagne 8,07 USD de moins que le filtre ciblé. Aucune promotion : [le diagnostic](paper-direction-2026-12-19.md) et la comparaison utilisent la même archive du 15 décembre 2026, environ 17 jours.

[Résultats détaillés](evidence-paper-short-entry-2026-12-19.json) · [Modèle](../../models/paper-short-entry.md) · [Revue](../../models/paper-short-entry.review.md).

## Configurations et mesures

`OFF` reproduit A0. `LONG_ONLY` omet toute proposition nette SELL à plat. `NO_SOLO_BREAKOUT_SHORT` n’omet que les SELL à plat attribués à breakout seul ; une confluence avec EMA reste éligible. L’intervention est limitée au banc de test après allocation, avant risque. Aucun recalcul d’un BUY minoritaire. Même sizing, même capital de 10 000 USD par produit, mêmes coûts et protections, sans break-even expérimental. Les ventes fermant un LONG sont conservées. Pas de réallocation de capital entre poches.

| Indicateur | A0 | LONG-only | Filtre ciblé |
|---|---:|---:|---:|
| Résultat avant commissions, glissement inclus (USD) | 124,34 | 117,26 | 135,39 |
| Commissions (USD) | 56,13 | 28,33 | 38,39 |
| Net réalisé (USD) | 68,21 | 88,93 | 97,00 |
| Rendement | 0,171 % | 0,222 % | 0,243 % |
| Gagnantes / clôturées | 92 / 162 | 50 / 81 | 71 / 116 |
| Taux de réussite | 56,79 % | 61,73 % | 61,21 % |
| Net moyen (USD) | 0,42 | 1,10 | 0,84 |
| Profit factor | 1,247 | 1,768 | 1,623 |
| Recul maximal | 0,1804 % | 0,1338 % | 0,1501 % |
| Exposition brute moyenne | 0,470 % | 0,279 % | 0,354 % |
| Rotation (× capital) | 5,04 | 2,61 | 3,43 |

LONG-only gagne 20,72 USD de plus uniquement grâce aux économies de commissions (+27,80 USD contre −7,08 USD avant commissions). Le filtre ciblé améliore aussi le brut (+11,06 USD) et économise 17,73 USD. Son recul maximal baisse de 16,78 % mais son exposition moyenne baisse de 24,59 % : pas de démonstration à exposition égale. Les pourcentages de variation du bénéfice ne sont pas des rendements du capital.

## Effet sur les occasions suivantes

| Net par actif (USD) | A0 | LONG-only | Filtre ciblé |
|---|---:|---:|---:|
| BTC | +9,20 | −3,21 | −1,40 |
| ETH | +13,33 | +30,67 | +35,67 |
| SOL | +23,45 | +28,94 | +36,89 |
| XRP | +22,23 | +32,54 | +25,84 |

Les deux variantes conservent 79 des 80 LONG par produit et instant d’exécution, perdent une entrée gagnante (+5,18 USD) et en ajoutent deux (+6,89 USD ensemble). Le net des 79 entrées communes passe de 82,02 à 82,05 USD dans les deux variantes, arrondi au centime. Une correspondance n’impose pas une taille identique.

- LONG-only : 102 propositions omises, aucun SHORT exécuté, 81 LONG pour +88,93 USD.
- Filtre ciblé : 60 propositions omises, 47 SHORT de référence absents (−27,06 USD), 35 SHORT conservés (+8,06 USD), aucun nouveau SHORT. Les 81 LONG rapportent +88,94 USD.

Une proposition n’est pas une exécution : des limites peuvent expirer et des signaux se répéter. Le résultat provient de replays complets, non de la soustraction des pertes historiques. BTC se dégrade dans les deux cas. Ne pas choisir d’exception par actif sur ces données. Comparer le candidat à A0 sur une autre fenêtre préenregistrée, sans toucher au [protocole P1.1b](paper-breakout-holdout-2026-12-19.md).

## Reproduction et vérification

V1 : [matrice de décision](../../models/paper-short-entry.test.ts). V2/V3 : [test de comparaison](../../apps/agent/scripts/paper-breakout-short.test.mjs), A0 identique à P1.1, 19 196 lignes MATCH par configuration, deux passes de chaque moteur avec empreintes identiques par moteur, omissions identiques, entrées interdites absentes et totaux rapprochés. Le test est optionnel et ne remplace aucun fichier existant.

```sh
d=$(mktemp -d)
PAPER_SHORT_REPORT="$d/result.json" pnpm --filter @dodash/agent test scripts/paper-breakout-short.test.mjs
# Le banc a évolué (analysis) et P1.7b modifie les sources du miroir (replay), pas les traces.
node - "$d/result.json" <<'JS'
const assert = require('node:assert/strict');
const current = require(process.argv[2]);
const frozen = require('./docs/analysis/evidence-paper-short-entry-2026-12-19.json');
// P1.7c extrait la configuration commune. Vérifier sa nouvelle empreinte avant de comparer les données.
assert.equal(current.versions.agent, '33ee78264f6c7d6694af5f7197ffd5d7c1c6ee78545c55240031c35023402a11');
for (const r of [current, frozen]) delete r.versions.agent;
for (const r of [current, frozen]) { delete r.versions.analysis; delete r.versions.replay; }
assert.deepEqual(current, frozen);
JS
```

### P1.7b — comparaison hors Vitest

Depuis la racine, avec les dépendances du workspace compilées, Node 22.15+ et SWI-Prolog local :

```sh
node packages/backtest/scripts/paper-abc-economic.mjs
```

Le [pilote](../../packages/backtest/scripts/paper-abc-economic.mjs) vérifie les octets des preuves [P1.5c/d](./evidence-paper-short-entry-2026-12-19.json) et [P1.5g](./evidence-paper-atr-trailing-2026-12-19.json), puis rejoue deux fois les trois portefeuilles sur la seule archive descriptive de décembre. Les indicateurs précalculés sont immuables ; les livres, stratégies et décisions sont recréés à chaque passage. Le chemin sans variante doit reproduire A ; B doit concorder avec les deux études. Le contrôle porte sur les 19 196 lignes ordonnées par bras (SHA-256), les omissions et les statistiques totales et par actif. Une divergence interrompt le script sans publier de résultat. `MATCH` atteste la reproduction du miroir, pas une validation prospective ni un lancement de campagne.
