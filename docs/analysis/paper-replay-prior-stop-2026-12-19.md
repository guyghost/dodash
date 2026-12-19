# P0.6e–P0.6f — Parité du rejeu miroir paper, 19 décembre 2026

**PP6 validé pour ce protocole local.** [Poches individuelles](evidence-paper-replay-prior-stop-2026-12-19/PRODUCT-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK-STOP_FIRST.json) et [portefeuille synchronisé](evidence-paper-replay-prior-stop-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK-STOP_FIRST.json) : `MATCH`, 19 196 clés comparées par périmètre, zéro divergence et aucune lacune de couverture. Ne pas additionner les deux expériences. [Modèle](../../models/paper-replay-prior-stop.md) · [Revue](../../models/paper-replay-prior-stop.review.md).

| Conventions cumulées | Lignes divergentes par actif (total) | Portefeuille |
|---|---:|---:|
| Ouverture suivante, ancre au fill, clôture courante | 18 129 | 18 136 |
| + `PAPER_WAKE` | 1 240 | 1 240 |
| + `SETTLEMENT_CLOSE` | 1 173 | 1 173 |
| + `PREVIOUS_MARK` | 22 | 22 |
| + `STOP_FIRST` | **0** | **0** |

Les huit témoins retrouvent les empreintes des traces [P0.6d](paper-replay-daily-risk-2026-12-19.md). Les 22 annulations pour stop prioritaire par périmètre ont donné 22 réductions MARKET sans signal brut dans chaque moteur. Premier cas : ETH le 30 novembre à 03:25 UTC. Le rejeu ne consomme pas les indicateurs du pas annulé ; le cycle suivant dispose du dernier snapshot évalué et des 200 bougies de prix. En portefeuille, les suiveurs n'utilisent que les publications BTC éligibles. Le comparateur continue de refuser un signal parasite.

Sur 40 000 USD initiaux, chaque moteur propose 359 ordres, sans refus sur l’archive : 203 limites exécutées, 121 MARKET exécutés, 13 expirations, 22 annulations. Aucun décalage de prix ou d’heure MARKET. Frais : 56,13 USD. Capital final : 40 068,21 USD, soit **+68,21 USD net**. Les 72 preuves d’ouverture UTC du rejeu par périmètre sont présentes. Les refus sont exercés par les scénarios ciblés, pas par ce résultat historique.

## Contrôles et reprise

- **V1 / PS1** : `paper-replay-prior-stop.test.ts` et `parity-replay.test.ts` — parent absent ou incohérent, double contact long/short, expiration, fill, stop ordinaire, modes incompatibles et défaut historique.
- **V2 / PS2** : `parity-replay.test.ts` — sentinelles interdisant la lecture du snapshot et l’appel des stratégies, fenêtre suivante et identité des indicateurs ; `paper-replay-parity.test.ts` et injection sur la ligne du stop — `SIGNAL` reste divergent.
- **V3 / PS3** : `parity-leader.test.ts` — BTC en attente, stop, retour sur HOLD, source externe individuelle et absence de lecture de cette source en portefeuille miroir.
- **V4 / PS4** : `parity-replay.test.ts` — minuit en fin de série, plafond, frais, réservation, veto, marque périmée et parent surdimensionné ; `interpreter.test.ts`, `passive-store.test.ts` et `multi-product-portfolio.machine.test.ts` — priorité, fraîcheur et inversion refusée. Voir aussi la [couverture PA1–PA5](paper-replay-parity-2026-12-19.md#vérification-du-protocole).
- **P0.6f** : [reprise individuelle](evidence-paper-replay-prior-stop-2026-12-19/PRODUCT-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK-STOP_FIRST-recovery.json) et [consolidée](evidence-paper-replay-prior-stop-2026-12-19/PORTFOLIO-PAPER_WAKE-SETTLEMENT_CLOSE-PREVIOUS_MARK-STOP_FIRST-recovery.json). Une paire agent continu/repris par périmètre : 227 interruptions après admission, 203 après commit, mêmes empreintes. Deux exécutions complètes indépendantes du rejeu pour chacune des cinq variantes par périmètre, reproductibles. Ce n’est pas un redémarrage du backtest à mi-série. Les empreintes se comparent entre répétitions du même moteur, pas entre moteurs : identifiants techniques et champs de diagnostic diffèrent.

## Reproduction

Même environnement, archive Hyperliquid 5 minutes du 28 novembre au 15 décembre 2026 (BTC, ETH, SOL, XRP) et [limites de P0.5](paper-replay-parity-2026-12-19.md). Depuis la racine :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_PRIOR_STOP_COMPARISON=1 PAPER_PARITY_REPORT="$out/report" pnpm --filter @dodash/agent test scripts/paper-parity-run.test.mjs
# P1.1b a changé le chargeur, P1.7b le miroir. Le pilote et le comparateur
# ont aussi évolué (diagnosticVersion). Conserver toutes les traces et reprises.
node -e 'const fs=require("node:fs"),assert=require("node:assert/strict"),dir="./docs/analysis/evidence-paper-replay-prior-stop-2026-12-19"; for(const f of fs.readdirSync(dir)){const a=require(`${dir}/${f}`),b=require(`${process.argv[1]}/${f}`);for(const r of [a,b]){delete r.versions;delete r.diagnosticVersion;}assert.deepEqual(a,b)}' "$out/report"
```

Les deux moteurs partagent les indicateurs précalculés (SWI, contrôlés sur échantillons avec Tau) et les hypothèses de courtage. `MATCH` porte sur les champs et tolérances de [PA1–PA5](../../models/paper-replay-parity.md), pas sur une exécution en carnet réel, une latence réseau ou une performance hors échantillon. Aucun changement de stratégie, de seuil, d’agent déployé ou de campagne active.
