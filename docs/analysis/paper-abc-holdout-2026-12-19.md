# P1.6 — Collecte et comparaison indépendante A/B/C

**19 décembre 2026 : `WAITING`.** Collecte Cloudflare programmée le **22 janvier 2027 à 00:00 UTC**. Sur 5 000 bougies, les 4 808 requises laissent environ 16 h de marge théorique, sans garantie de disponibilité. Ne pas décaler la fenêtre ni compléter une archive trouée. La [collecte P1.1b du 5 janvier](paper-breakout-holdout-2026-12-19.md) reste distincte ; ne pas ajuster P1.6 à ses résultats.

Le [protocole](../../models/paper-abc-holdout.md) et les [paramètres figés](../../models/paper-abc-holdout.json) comparent A (référence), B (A sans ouvertures SHORT breakout seul) et C (B avec suivi ATR uniquement). Trois portefeuilles indépendants de 40 000 USD chacun sur BTC, ETH, SOL et XRP. Échauffement le 5 janvier à 07:20 UTC, puis débuts de bougie du 6 janvier à 00:00 inclus au 22 janvier à 00:00 exclu. Par actif : 200 bougies d’échauffement et 4 608 décisions.

**Chemin normal :** [exporter l’archive R2 après `COMPLETE`](../operations/paper-holdout-cloud-2026-12-19.md), puis passer directement à la commande de comparaison. Ne pas lancer la capture locale en parallèle.

## Capture locale de secours uniquement, cron arrêté et archive R2 absente

Avant la clôture, préparer `pnpm --filter @dodash/models build` puis `pnpm check`. Choisir deux chemins **inexistants**, avec parent existant hors `evidence-paper-*`. À la clôture :

```sh
archive="$HOME/dodash-abc-20270122"
rapport="$HOME/dodash-abc-20270122.json"
bun packages/backtest/scripts/collect-abc-holdout.ts "$archive"
```

Avant échéance, `WAITING` ne crée rien. Après échéance, seul le collecteur interroge Hyperliquid, sans identifiants. Conserver ensemble `abc-holdout-5m.json` et `abc-holdout-manifest.json`, sans autre fichier. Si la capture échoue, vérifier la cause et les chemins avant tout nouvel essai. Après succès, dans le même terminal, lancer hors ligne :

## Comparaison hors ligne après export R2 ou capture de secours

```sh
PAPER_ABC_ARCHIVE="$archive" PAPER_ABC_REPORT="$rapport" \
  pnpm --filter @dodash/agent test scripts/paper-abc-holdout.test.mjs --reporter=verbose
```

## Lecture du rapport

Lire `status`, pas seulement le code de sortie. `INVALID` interrompt la comparaison sans rapport. `INCONCLUSIVE` indique moins de 30 clôtures dans au moins un bras ou un PF/Sharpe nécessaire indisponible. Pour confirmer B, son net doit dépasser celui de A ; pour confirmer C, il doit ensuite dépasser B. Chaque candidat doit avoir un net positif, un PF > 1,15, un Sharpe calendaire positif et un drawdown maximal ≤ celui de A et ≤ 25 %.

- `NOT_CONFIRMED` : B échoue ; C reste décrit mais ne peut pas être retenu.
- `FILTER_ONLY` : B passe, pas C.
- `FILTER_AND_ATR` : les deux comparaisons passent. Aucun statut ne déclenche une promotion ou une campagne.

`arms` distingue les propositions écartées des ordres et exécutions. Le net comprend le latent à la dernière clôture sans liquidation forcée. Les positions ouvertes ne comptent pas comme des clôtures. `differences` rapproche B−A, C−B et C−A par actif, sens, instant et prix d’entrée. `topThreeShareOfAbsoluteChanges` mesure la concentration des trois plus grands écarts absolus, sans seuil de décision.

## Vérification avant la fenêtre

- V1 — [archive ABC indépendante](../../packages/backtest/test/abc-holdout-input.test.ts) et [no archive access before closure](../../apps/agent/scripts/paper-abc-holdout.test.mjs) : calendrier, intégrité, séparation des simulations et création exclusive.
- V2 — [banc historique](../../apps/agent/scripts/paper-breakout-short.test.mjs) : les quatre études P1.5c–g reproduisent les rapports hors empreinte d’analyse. Traces, portefeuille et omissions de B identiques. [Tests du modèle](../../models/paper-abc-holdout.test.ts) : traces identiques permises, configurations permutées rejetées.
- V3 — `PAPER_ABC_SMOKE=1 pnpm --filter @dodash/agent test scripts/paper-abc-holdout.test.mjs` sans variables d’archive ou de rapport : données historiques décalées, transport simulé, 12 passages, 18 432 clés concordantes par bras. [Comptabilité](../../apps/agent/scripts/breakout-stats.test.mjs) et [rapprochements](../../apps/agent/scripts/paper-abc-report.test.mjs) : limites, frais, positions résiduelles et écarts. Aucun résultat prospectif produit.
- V4 — [tests de décision](../../models/paper-abc-holdout.test.ts) : 29/30 clôtures, métriques absentes, seuils, égalités et ordre des comparaisons.
