# P0.6b — Protection passive du rejeu miroir, 19 décembre 2026

**Les protections concordent sur les deux périmètres ; PP6 reste DIVERGENT.** La variante locale `SETTLEMENT_CLOSE` initialise la protection avec la clôture de règlement, sans reprendre ses mèches. L’ATR initial reste celui de la décision, le prix d’exécution reste le prix limite, et la moyenne inclut les frais maker. Aucun changement de l’agent, du backtest par défaut, des seuils ou des campagnes. [Modèle](../../models/paper-passive-protection.md) · [Revue](../../models/paper-passive-protection.review.md) · [Référence P0.6a](paper-market-execution-2026-12-19.md).

## Résultats par rapport à l’agent

19 196 clés comparées à chaque passage, sans trou ni resynchronisation. Les nombres indiquent les lignes avec au moins un écart, pas des transactions distinctes.

| Variante MARKET / ancre passive | Poches indépendantes | Portefeuille consolidé | PnL net du rejeu |
|---|---:|---:|---:|
| NEXT_OPEN / FILL_PRICE | [18 129](evidence-paper-passive-protection-2026-12-19/PRODUCT-NEXT_OPEN-FILL_PRICE.json) | [18 136](evidence-paper-passive-protection-2026-12-19/PORTFOLIO-NEXT_OPEN-FILL_PRICE.json) | +71,93 USD |
| PAPER_WAKE / FILL_PRICE | [1 240](evidence-paper-passive-protection-2026-12-19/PRODUCT-PAPER_WAKE-FILL_PRICE.json) | [1 240](evidence-paper-passive-protection-2026-12-19/PORTFOLIO-PAPER_WAKE-FILL_PRICE.json) | +68,21 USD |
| PAPER_WAKE / SETTLEMENT_CLOSE | [1 173](evidence-paper-passive-protection-2026-12-19/PRODUCT-PAPER_WAKE-SETTLEMENT_CLOSE.json) | [1 173](evidence-paper-passive-protection-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE.json) | +68,21 USD |

Les quatre traces de référence des deux moteurs par périmètre reproduisent les empreintes P0.6a. Dans la dernière variante, les 359 ordres, 324 exécutions, 13 expirations, 22 annulations et 56,13 USD de frais concordent avec l’agent. Sur 203 exécutions passives appariées dont 162 protégées au règlement, les écarts d’extrême initial passent de 73 à 0, de stop initial de 10 à 0 et de stop actualisé de 4 à 0. Aucune protection manquante d’un seul côté. Les 75 lignes PROTECTION disparaissent ; 8 avaient aussi un autre écart, d’où 67 lignes divergentes de moins. Aucun gain de rendement ne découle de cette correction sur cette archive déjà utilisée pour l’optimisation.

Exemple `xrp` dans les JSON : le 29 novembre à 13:25 UTC, le fill reste 0,92921, la moyenne 0,929302921 et l’extrême initial vaut désormais 0,94203 des deux côtés. La mèche à 0,94554 n’est pas utilisée. Les stops concordent dès le règlement puis après actualisation.

## Ce qui reste

`residuals.dailyByProductDay` isole **quatre journées-produit** : l’écart de PnL journalier agent moins rejeu reste constant sur chacune des 288 clôtures, à partir de 00:00 UTC.

| Jour UTC | Produit | Écart USD |
|---|---|---:|
| 6 décembre | SOL | −1,6885 |
| 9 décembre | ETH | −0,9696 |
| 12 décembre | BTC | −0,6223 |
| 12 décembre | SOL | +0,2255 |

Ces 1 152 observations ne sont pas des pertes à additionner. La base d’ouverture UTC est à vérifier avant toute conclusion sur les refus de risque. Les 22 lignes SIGNAL comportent toutes une annulation `PRIOR_STOP` chez les deux moteurs : l’agent saute les stratégies et le rejeu conserve des signaux bruts. Une ligne cumule les deux codes. Aucun ordre divergent sur cette série, mais le traitement du précédent indicateur mérite un test séparé.

## Reproduction et couverture

Même environnement et archive que P0.6a. Les empreintes des fichiers sélectionnés, des paramètres, de l’archive et des traces figurent dans les JSON. Chaque fichier `-recovery.json` confirme un second rejeu identique et une reprise agent identique après 227 interruptions d’admission et 203 après commit.

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_PROTECTION_COMPARISON=1 PAPER_PARITY_REPORT="$out/report" pnpm --filter @dodash/agent test scripts/paper-parity-run.test.mjs
# Depuis P0.6d, les métadonnées ont évolué ; vérifier les empreintes des trajectoires.
node -e 'for (const f of require("node:fs").readdirSync(process.argv[1]).filter(f=>!f.endsWith("-recovery.json"))) require("node:assert/strict").deepEqual(require(`./docs/analysis/evidence-paper-passive-protection-2026-12-19/${f}`).traceHashes,require(`${process.argv[1]}/${f}`).traceHashes)' "$out/report"
```

- V1 : `paper-passive-protection.test.ts` (temps, OHLC et mèches), `paper-replay-parity.test.ts` (manifestes) et `parity-replay.test.ts` (témoins, modes, mutation future).
- V2 : `parity-replay.test.ts` (long/short, ATR, coûts, non-contact, double contact, solde total), `paper-position-protection.test.ts` (stop monotone), `interpreter.test.ts` (« conserve l’ancre du stop après réduction partielle à T+D »). La réduction partielle est testée côté interpréteur, pas forcée dans le rejeu A0 qui demande une sortie totale. XRP vérifié par le modèle et sur la campagne réelle.
- V3 : `paper-parity-run.test.mjs` (six passages avec répétition et reprise, preuves XRP et écarts résiduels), `parity-replay.test.ts` (garde multi et exposition libérée).
