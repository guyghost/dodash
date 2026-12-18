# Runbook — Agent paper parallèle `p7-daily--multi` (`ONE_DAY`, `target-exposure`)

**Objectif :** faire tourner un second agent paper multi-produits (`4 × 10 000 $ = 40 000 $`) sur la politique P7 (`TARGET_EXPOSURE`, `costAwareRebalance: true`, `ONE_DAY`) en parallèle de `btc-usd--multi`, sans jamais arrêter, modifier ni réinitialiser `btc-usd--multi`.

## 1. Isolation garantie par Durable Object

Dans `dodash-paper-dashboard-api` et `dodash-paper-agent`, chaque `:agentName` route vers une instance Durable Object + SQLite distincte (`idFromName(agentName)`).

- `btc-usd--multi` conserve son état, son carnet et son historique intact.
- `p7-daily--multi` possède son propre portefeuille (`40 000 $`), son propre planning quotidien (`intervalSeconds: 86400`, cron `1 0 * * *` à `00:01 UTC`, avec reprises transitoires assurées par `retryTick` dans la fenêtre de `2 h`) et ses propres cycles.
- Aucun changement de configuration Wrangler ni création de Worker supplémentaire n’est nécessaire.

## 2. Profil validé ([p7-daily-multi.config.json](../../apps/agent/scripts/p7-daily-multi.config.json))

- **Capital initial :** `10 000 $` par créneau × 4 paires (`BTC-USD`, `ETH-USD`, `SOL-USD`, `XRP-USD`), soit `40 000 $`.
- **Politique :** `target-exposure` (`TARGET_EXPOSURE`), `timeframe: "ONE_DAY"`, `candleLimit: 240`, `volTarget: 0.5`, `trendSmaPeriod: 200`, `volPeriod: 30`, `driftThreshold: 0.1`, `minOrderNotional: 10`, `costAwareRebalance: true`.
- **Coûts simulés :** `feeBps: 6`, `slippageBps: 2` (alignés avec le benchmark `B2_P7_4PAIRS_HL` de [paper-optimization-2026-12-15.md](../analysis/paper-optimization-2026-12-15.md)).
- **Mode :** `executionMode: "paper"` strict (`LIVE_TRADING_ENABLED=false`, `HYPERLIQUID_PERP_TRADING_ENABLED=false`).

## 3. Démarrage manuel (à exécuter uniquement sur décision opérateur)

Prérequis : `DASHBOARD_ACCESS_TOKEN` en variable d’environnement locale (ne jamais écrire de jeton dans le dépôt) et Workers paper déjà à jour.

```sh
# Exiger DASHBOARD_ACCESS_TOKEN depuis l'environnement du shell opérateur
: "${DASHBOARD_ACCESS_TOKEN:?Définir DASHBOARD_ACCESS_TOKEN}"
BASE="https://dodash-paper-dashboard-api.guyghost.workers.dev/api/agents"

# 1. Vérifier que btc-usd--multi reste actif et inchangé
curl -sS "$BASE/btc-usd--multi/state"

# 2. Contrôler l'état initial de p7-daily--multi (doit être vierge / arrêté)
curl -sS "$BASE/p7-daily--multi/state"

# 3. Démarrer p7-daily--multi avec le profil P7 4 paires
curl -sS -X POST "$BASE/p7-daily--multi/start" \
  -H "Authorization: Bearer $DASHBOARD_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  --data @apps/agent/scripts/p7-daily-multi.config.json

# 4. Vérifier la vue consolidée du portefeuille P7 et l'absence d'impact sur btc-usd--multi
curl -sS "$BASE/p7-daily--multi/portfolio"
curl -sS "$BASE/btc-usd--multi/portfolio"
```

## 4. Observation dans le dashboard

- Ouvrir le dashboard avec `?agent=p7-daily--multi`, ou choisir **`p7-daily--multi`** dans le sélecteur de cible de connexion (`btc-usd--multi` / `p7-daily--multi`).
- En observation sans jeton (`read-only`), `?agent=p7-daily--multi` pré-sélectionne l’agent P7 tout en conservant `btc-usd--multi` par défaut si aucun paramètre n’est fourni.
