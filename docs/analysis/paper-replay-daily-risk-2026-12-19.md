# P0.6d — Parité du PnL journalier paper, 19 décembre 2026

**Les 1 152 écarts de PnL journalier disparaissent dans chaque périmètre. PP6 reste DIVERGENT sur 22 lignes de signaux.** Aucun seuil, aucune campagne ni règle du moteur par défaut n’a changé. [Modèle](../../models/paper-replay-daily-risk.md) · [Revue](../../models/paper-replay-daily-risk.review.md) · [Témoin P0.6b](paper-passive-protection-2026-12-19.md).

## Résultats

Chaque expérience compare 19 196 clés, sans trou, sur BTC, ETH, SOL et XRP. Les deux périmètres ne s’additionnent pas. Tous les témoins retrouvent les empreintes de lignes de P0.6b.

| Variante du rejeu | Lignes divergentes, poches indépendantes | Lignes divergentes, portefeuille consolidé |
|---|---:|---:|
| Ouverture suivante, ancre au fill | [18 129](evidence-paper-replay-daily-risk-2026-12-19/PRODUCT-NEXT_OPEN-FILL_PRICE-CURRENT_CLOSE.json) | [18 136](evidence-paper-replay-daily-risk-2026-12-19/PORTFOLIO-NEXT_OPEN-FILL_PRICE-CURRENT_CLOSE.json) |
| MARKET au réveil, ancre au fill | [1 240](evidence-paper-replay-daily-risk-2026-12-19/PRODUCT-PAPER_WAKE-FILL_PRICE-CURRENT_CLOSE.json) | [1 240](evidence-paper-replay-daily-risk-2026-12-19/PORTFOLIO-PAPER_WAKE-FILL_PRICE-CURRENT_CLOSE.json) |
| Ancre à la clôture de règlement, base UTC courante | [1 173](evidence-paper-replay-daily-risk-2026-12-19/PRODUCT-PAPER_WAKE-SETTLEMENT_CLOSE-CURRENT_CLOSE.json) | [1 173](evidence-paper-replay-daily-risk-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE-CURRENT_CLOSE.json) |
| Même configuration, base UTC sur la marque précédente | [22](evidence-paper-replay-daily-risk-2026-12-19/PRODUCT-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK.json) | [22](evidence-paper-replay-daily-risk-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK.json) |

Une ligne cumulait les codes `BOOK` et `SIGNAL`, d’où 1 151 lignes divergentes de moins. Les 22 écarts restants correspondent tous à `PRIOR_STOP` : l’agent saute les stratégies, le rejeu expose encore les signaux bruts. Aucune correction ni suppression de ces signaux ici.

Le miroir et l’agent proposent chacun 359 ordres, dont 324 exécutés, 13 expirés et 22 annulés. Ils finissent à 40 068,21 USD pour 40 000 USD initiaux (PnL net +68,21 USD, frais 56,13 USD). Aucun refus de risque sur l’archive. L’alignement du PnL journalier ne prouve donc pas à lui seul le comportement aux limites, ni une hausse du rendement.

## Ouverture de la journée UTC

`PREVIOUS_MARK` est une option du diagnostic A0 5 min uniquement, sous `PAPER_WAKE` et `SETTLEMENT_CLOSE`. Au premier réveil du jour, le rejeu ouvre la fenêtre sur le livre précédent avant règlement et sur sa dernière clôture acceptée. À plat au démarrage, le cash suffit. Après règlement passif, le moteur réévalue la position à la clôture courante avant le risque ; après tout MARKET, il publie l’équité nette de frais. En portefeuille, chaque poche est roulée avant la première proposition du lot. Une donnée manquante n’est pas remplacée par le prix d’acquisition.

Pour chaque périmètre, `dailyOpenings` contient 72 observations (4 produits × 18 dates UTC, première et dernière journées partielles). Les 68 marques antérieures ont été rapprochées des bougies de l’archive et les bases recalculées à partir du cash et de la position signée. Les quatre démarrages sont à plat. Les 72 PnL publiés en ouverture concordent exactement avec l’agent. Voici les quatre pas d’ouverture avec un PnL non nul, en USD :

| Minuit UTC | Poche | Équité d’ouverture | PnL avant risque | PnL publié par les deux moteurs |
|---|---|---:|---:|---:|
| 6 décembre | SOL | 9 996,5287 | −1,6885 | −2,2387 |
| 9 décembre | ETH | 10 029,9894 | −0,9696 | −0,9696 |
| 12 décembre | BTC | 9 999,3924 | −0,6223 | −0,6223 |
| 12 décembre | SOL | 10 015,3367 | +0,2255 | +0,2255 |

Le 12 décembre, BTC était à plat avant règlement. Utiliser le livre après règlement comme base ferait disparaître la variation initiale. Le 6 décembre sur SOL, la valeur fournie au risque et celle publiée après exécution sont distinctes : il ne faut pas déduire les frais une seconde fois.

## Reproduction et vérification

Même archive Hyperliquid et mêmes limites de simulation que [P0.5](paper-replay-parity-2026-12-19.md). Depuis la racine, Node 22.23.3, pnpm 11.23.0 et SWI-Prolog 11.0.3 :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_DAILY_RISK_COMPARISON=1 PAPER_PARITY_REPORT="$out/report" pnpm --filter @dodash/agent test scripts/paper-parity-run.test.mjs
node -e 'for (const f of require("node:fs").readdirSync(process.argv[1]).filter(f=>!f.endsWith("-recovery.json"))) require("node:assert/strict").deepEqual(require(`./docs/analysis/evidence-paper-replay-daily-risk-2026-12-19/${f}`).traceHashes,require(`${process.argv[1]}/${f}`).traceHashes)' "$out/report"
```

- **V1** — `paper-replay-daily-risk.test.ts` : ouverture à plat, marque datée même stale, long/short, horloges et valorisations invalides. `paper-replay-parity.test.ts` : manifeste incompatible ou preuve absente. `parity-replay.test.ts` : base stable à minuit et au pas suivant, modes isolés.
- **V2** — `parity-replay.test.ts` : règlement maker, expiration, réduction MARKET à minuit, frais taker et admission ETH après publication BTC, refus local et consolidé au seuil exact et admission avec 0,000001 USD de marge. `multi-product-portfolio.machine.test.ts` : clôture autorisée et inversion refusée sous perte consolidée, test direct de l’acteur car le rejeu demande la fermeture totale.
- **V3** — `paper-parity-run.test.mjs` : quatre variantes par périmètre, répétition de chaque rejeu, une paire agent continu/repris indépendante par périmètre. Les fichiers `-recovery.json` confirment des empreintes identiques après 227 interruptions d’admission et 203 après commit par périmètre ; les pannes simulées ne sont pas multipliées par les variantes.
