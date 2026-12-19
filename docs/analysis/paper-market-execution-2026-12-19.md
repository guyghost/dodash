# P0.6a — Effet du mode miroir MARKET, 19 décembre 2026

**Résultat : les ordres, les exécutions et le PnL final concordent sur cette archive. PP6 reste DIVERGENT.** Le changement ne concerne que le diagnostic local. Pas de modification de l’agent, de la politique de réentrée, des limites passives, du backtest par défaut ou des campagnes. [Modèle](../../models/paper-market-execution.md) · [Revue](../../models/paper-market-execution.review.md) · [Témoin P0.5](paper-replay-parity-2026-12-19.md).

| Mesure | Agent | Rejeu NEXT_OPEN | Rejeu PAPER_WAKE |
|---|---:|---:|---:|
| Ordres / exécutés | 359 / 324 | 361 / 326 | 359 / 324 |
| MARKET exécutés | 121 | 121 | 121 |
| LIMIT exécutées / expirées / annulées | 203 / 13 / 22 | 205 / 13 / 22 | 203 / 13 / 22 |
| Frais USD | 56,1257 | 56,2743 | 56,1257 |
| PnL net USD | +68,2097 | +71,9271 | +68,2097 |
| Capital final USD | 40 068,2097 | 40 071,9271 | 40 068,2097 |
| MARKET non appariés / prix différents / heures différentes par rapport à l’agent | — | 0 / 94 / 121 | 0 / 0 / 0 |

Chaque expérience part de 4 × 10 000 USD. Les deux périmètres donnent les mêmes totaux par moteur ; ne pas les additionner. L’écart de +3,72 USD du témoin disparaît quand **le prix, l’horloge et le moment de publication du livre changent ensemble**. Pas d’attribution au seul slippage, ni d’amélioration du rendement de l’agent. Ce prix simulé ne prédit pas une cotation réelle.

| Périmètre | Témoin : lignes divergentes | Miroir : lignes divergentes | Clés comparées par passage |
|---|---:|---:|---:|
| Poches indépendantes | [18 129](evidence-paper-market-execution-2026-12-19/PRODUCT-NEXT_OPEN.json) | [1 240](evidence-paper-market-execution-2026-12-19/PRODUCT-PAPER_WAKE.json) | 19 196 |
| Consolidé | [18 136](evidence-paper-market-execution-2026-12-19/PORTFOLIO-NEXT_OPEN.json) | [1 240](evidence-paper-market-execution-2026-12-19/PORTFOLIO-PAPER_WAKE.json) | 19 196 |

## ETH, 7 décembre UTC

Les événements `eth` des quatre JSON montrent la vente MARKET décidée à 04:55. L’agent et le miroir soldent immédiatement à 04:55:00.001 ; le témoin comptabilise au pas suivant une exécution à 04:55:00.000. À 05:10, le témoin propose un achat LIMIT, exécuté à 05:15 ; la vente LIMIT décidée à 05:15 est exécutée à 05:20. Agent et miroir restent à plat sur ces trois pas.

À données et signaux du témoin constants, le filtre `filterPaperEntrySignals` ne conserve aucun signal actif pour 899 999 ms écoulées et conserve `breakout:BUY` à 900 000 et 900 001 ms. Ce seuil strict explique pourquoi l’achat est bloqué dans le miroir. Cela ne tranche pas la question métier de préférer trois bougies ou quinze minutes révolues : le filtre n’a pas changé.

## Écarts à traiter

Les codes peuvent se recouvrir sur une même ligne. Dans chaque périmètre miroir :

- **BOOK : 1 152 lignes.** Première différence de chaque actif touché sur `dailyPnl`, à minuit UTC : SOL le 6 décembre (576 lignes au total), ETH le 9 (288), BTC le 12 (288). Exemple SOL : −2,2387 contre −0,5502 USD. L’agent ouvre la fenêtre sur la dernière marque acceptée et le rejeu utilise l’equity courante. Tester ces bases à seuil journalier contraint avant de conclure sur le risque ; aucun refus historique.
- **PROTECTION : 75 lignes.** Sur 162 paires protégées, 73 extrêmes et 10 stops différents au règlement ; après actualisation, 4 stops restent différents. Premier exemple XRP le 29 novembre à 13:25 UTC : extrême 0,94203 contre 0,929302921. L’ancre passive n’a pas été modifiée.
- **SIGNAL : 22 lignes.** Premier cas ETH : aucun signal brut contre trois. Vérifier les chemins de réduction prioritaire qui court-circuitent les stratégies dans l’agent. L’égalité de ce nombre avec les 22 annulations ne suffit pas à établir une correspondance individuelle.

## Reproduire et vérifier

Même archive, fenêtres glissantes de 200 bougies, indicateurs partagés et limites de simulation que [P0.5](paper-replay-parity-2026-12-19.md). Node 22.23.3, pnpm 11.23.0, SWI-Prolog 11.0.3. Les empreintes de sources, de configuration, de données et de lignes figurent dans chaque JSON. La répétition du témoin vérifie les empreintes de lignes P0.5, pas l’identité des sources après instrumentation.

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_MARKET_COMPARISON=1 PAPER_PARITY_REPORT="$out/report" pnpm --filter @dodash/agent test scripts/paper-parity-run.test.mjs
# Après P0.6b, les métadonnées ont évolué ; vérifier les empreintes des trajectoires.
node -e 'for (const s of ["PRODUCT","PORTFOLIO"]) for (const m of ["NEXT_OPEN","PAPER_WAKE"]) require("node:assert/strict").deepEqual(require(`./docs/analysis/evidence-paper-market-execution-2026-12-19/${s}-${m}.json`).traceHashes,require(`${process.argv[1]}/${s}-${m}.json`).traceHashes)' "$out/report"
```

- **V1** : `paper-market-execution.test.ts` (bornes, modes et prix) ; `parity-replay.test.ts` (grille, dernier ordre, absence de lecture future, option incompatible).
- **V2–V3** : `parity-replay.test.ts` (long/short, refus, double contact, coûts, minuit, libération d’exposition, seuil de réentrée) et `paper-parity-run.test.mjs` (ETH réel).
- **V4** : `paper-replay-parity.test.ts` (contrat des horloges et absence de règlement), `paper-parity-run.test.mjs` (témoin, miroir, répétition et pannes). Chaque fichier `-recovery.json` atteste 227 interruptions après admission et 203 après commit, sans différence de trace, ainsi qu’un second rejeu identique. Ce ne sont pas des redémarrages distants.
- Vérifications locales : 949 tests modèles, 189 backtest, `pnpm check` et `pnpm test` 20/20 tâches, lint sans erreur (deux avertissements existants).
