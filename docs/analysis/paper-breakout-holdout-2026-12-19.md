# P1.1b — Collecte et validation indépendante de breakout

**État au 19 décembre 2026 : `WAITING`.** Collecte Cloudflare programmée le **5 janvier 2027 à 00:00 UTC**. Sur une profondeur de 5 000 bougies, les 4 808 nécessaires ne laissent que 192 × 5 min = 16 h de marge théorique, sans garantie de disponibilité. Ne pas déplacer la fenêtre en cas de données manquantes.

Le [protocole figé](../../models/paper-breakout-holdout.md) compare les deux configurations de [P1.1](paper-breakout-comparison-2026-12-19.md) sur BTC, ETH, SOL et XRP. Après 200 bougies d’échauffement depuis le 19 décembre à 07:20 UTC, retenir les débuts de bougie du 20 décembre 2026 à 00:00 inclus au 5 janvier 2027 à 00:00 exclu. Soit 4 608 décisions par actif et 18 432 par configuration.

**Chemin normal :** [exporter l’archive R2 après `COMPLETE`](../operations/paper-holdout-cloud-2026-12-19.md), puis passer directement à la commande de comparaison. Ne pas lancer la capture locale en parallèle.

## Capture locale de secours uniquement, cron arrêté et archive R2 absente

Préparer l’environnement avant la clôture : `pnpm --filter @dodash/models build` puis `pnpm check`. Utiliser un répertoire parent existant, hors des dossiers `evidence-paper-*`. Les deux chemins ci-dessous doivent être nouveaux.

```sh
archive="$HOME/dodash-holdout-20270105"
rapport="$HOME/dodash-holdout-20270105.json"
bun packages/backtest/scripts/collect-breakout-holdout.ts "$archive"
```

Avant la clôture, `WAITING` ne crée rien. Après la clôture, la capture interroge les prix publics Hyperliquid sans identifiants. Conserver ensemble `holdout-5m.json` et `holdout-manifest.json`, sans ajouter de fichier dans l’archive. Une fois la capture réussie, lancer dans le même terminal le rejeu hors ligne :

## Comparaison hors ligne après export R2 ou capture de secours

```sh
PAPER_HOLDOUT_ARCHIVE="$archive" PAPER_HOLDOUT_REPORT="$rapport" \
  pnpm --filter @dodash/agent test scripts/paper-breakout-holdout.test.mjs --reporter=verbose
```

Lire le statut du rapport, pas seulement le code de sortie. `INVALID` indique des preuves insuffisantes ou incompatibles ; une archive invalide interrompt le test sans rapport. `INCONCLUSIVE` indique moins de 30 clôtures dans un bras ou une métrique requise indisponible. `CONFIRMED` exige que le retrait améliore strictement le PnL net, positif, sans augmenter le drawdown (plafond 25 %), avec PF > 1,15 et Sharpe calendaire positif. Sinon : `NOT_CONFIRMED`. Publier les deux bras valides, y compris les positions résiduelles valorisées sans liquidation fictive. Aucun statut n’autorise une activation.

## Contrôles effectués avant la fenêtre

- [V1 — collecte et préparation](../../packages/backtest/test/breakout-holdout-input.test.ts) : bornes, intégrité de la grille et rejet des archives incompatibles.
- [V2 — synthetic full window](../../apps/agent/scripts/paper-breakout-holdout.test.mjs) : simulation complète avec `PAPER_HOLDOUT_SMOKE=1`, données historiques décalées, deux moteurs répétés par bras. Le [témoin P1.1](evidence-paper-breakout-comparison-2026-12-19.json) a été reproduit à l’octet près. Cette simulation ne mesure pas les performances futures.
- [V3 — comptabilité](../../apps/agent/scripts/breakout-stats.test.mjs) : positions ouvertes, réservations, frais, clôtures nulles et PF sans perte.
- [V4 — décision](../../models/paper-breakout-holdout.test.ts) : seuils et égalités, sans modification de l’agent.
