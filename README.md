# DoDash

Bot de trading stateful pour Cloudflare Agents, construit comme un monorepo
pnpm/Turborepo. Le cœur fonctionnel est pur et déterministe ; les Workers
Cloudflare portent les effets réseau, la planification, les secrets et la
persistance.

> Le mode `paper` est la valeur par défaut. Le mode `live` peut placer de vrais
> ordres Coinbase et reste fermé tant qu'il n'est pas explicitement activé et
> correctement configuré.

## Architecture

```mermaid
flowchart LR
  UI["Dashboard React + XState"] -->|"Bearer dashboard"| PROXY["Dashboard API Worker"]
  PROXY -->|"Service binding + CONTROL_API_TOKEN"| AGENT["TradingAgent Durable Object"]
  AGENT -->|"Service binding"| MCP["MCP Market Data Worker"]
  MCP --> COINBASE_DATA["Coinbase market data"]
  AGENT --> CORE["Indicators · strategies · allocation · risk"]
  AGENT --> SQLITE["Durable Object SQLite"]
  AGENT -->|"ES256 JWT · live opt-in"| COINBASE_TRADE["Coinbase Advanced Trade"]
  BACKTEST["Backtest runner"] --> CORE
```

| Zone | Rôle |
| --- | --- |
| `models/` | Machines XState, événements, transitions, invariants et revues |
| `models/formal/` | Spécifications et preuves formelles Lean 4 (« Lean-as-Spec ») + oracle de conformité |
| `packages/domain` | Primitives validées et résultats typés |
| `packages/indicators-prolog` | Indicateurs purs exécutés via Tau-Prolog |
| `packages/strategies` | Registre, signaux et décorateurs déterministes de stratégie |
| `packages/allocator`, `packages/risk` | Décision déterministe et garde-fous |
| `packages/paper-execution` | Exécution paper pure partagée par le runtime et le backtest |
| `packages/backtest` | Rejeu du même cœur métier sans I/O |
| `apps/mcp-market-data` | MCP et frontière Coinbase read-only, cache KV |
| `apps/agent` | Durable Object, Alarm API, SQLite et exécution Coinbase |
| `apps/dashboard-api` | Proxy de contrôle same-origin, authentifié et borné |
| `apps/dashboard` | Surface React et Worker public d'assets pilotés par le modèle de session |

Le LLM ne décide d'aucune transition. Les signaux entrent dans les modèles ;
seules les machines et règles déterministes choisissent les états suivants.

## Prérequis et vérification

- Node.js 22
- pnpm 11.23 via Corepack
- un compte Cloudflare uniquement pour le provisioning ou le déploiement

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
pnpm --filter @dodash/dashboard test:sites
pnpm verify:formal
```

`pnpm verify:formal` vérifie l'absence d'échappatoires (`sorry`, `admit`,
`axiom`, `unsafe`), compile les preuves Lean 4 (`models/formal/`), contrôle la
parité de `models/formal/oracle-vectors.json` avec le binaire natif
`dodash-oracle` et rejoue les vecteurs sous Vitest contre `tradingCycleMachine`
et `@dodash/risk` (requiert `elan` épinglé sur `models/formal/lean-toolchain`).

Si le shim Corepack de la machine est indisponible après l'installation des
dépendances, `npm run verify:local` exécute les contrôles de secrets, types,
tests, builds et artefacts Sites sans se réinvoquer via pnpm. Le gate
`pnpm verify:push` reste la référence avant push, car il ajoute l'audit pnpm.

Le dashboard peut être inspecté sans secret avec **Voir la démo** :

```sh
pnpm --filter @dodash/dashboard dev
```

## Configuration des Workers

Copier les exemples `.dev.vars.example` en `.dev.vars` dans :

- `apps/mcp-market-data` pour `INTERNAL_SERVICE_TOKEN` ;
- `apps/agent` pour les tokens internes et, facultativement, Coinbase live ;
- `apps/dashboard-api` pour le token opérateur et le token de contrôle Agent.

Les tokens doivent contenir au moins 32 caractères. En production, les placer
avec `pnpm exec cf workers secrets update <NOM> --text "<VALEUR>"` et ne jamais
les écrire dans `cloudflare.config.ts`. Le namespace KV `dodash-market-cache`
est provisionné séparément (`cf kv namespaces create`) et son identifiant est
versionné dans `apps/mcp-market-data/cloudflare.config.ts`.

**Secret interne partagé** : `INTERNAL_SERVICE_TOKEN` de `apps/agent` doit
être **la même valeur** que celle de `apps/mcp-market-data/.dev.vars`
(idem, `CONTROL_API_TOKEN` de `apps/dashboard-api` doit être la même valeur
que celle de `apps/agent`). Un token généré indépendamment provoque des 401
interne, masqués en `AUTHENTICATION_FAILURE` (phase `market-data`) côté cycle.

### Stack local (`cf dev`)

Deux prérequis pour que le premier démarrage fonctionne :

1. Builder d'abord les paquets workspace (`pnpm build`) : les workers
   résolvent `@dodash/*` via leurs `dist/` — sans build, `cf dev`
   échoue avec `Could not resolve "@dodash/domain"`.
2. Quand les trois workers tournent côte à côte, donner à chacun un port
   HTTP **et** un port debugger distincts (sinon `Address already in use
   (127.0.0.1:9229)`, le message d'erreur renvoyant trompeusement vers
   `--port`) :

```sh
pnpm build
cd apps/mcp-market-data && pnpm exec cf dev -- --port 8787 --inspector-port 9229
cd apps/agent           && pnpm exec cf dev -- --port 8788 --inspector-port 9230
cd apps/dashboard-api   && pnpm exec cf dev -- --port 8789 --inspector-port 9231
```

Les bindings de service se connectent automatiquement entre sessions
`cf dev` locales (`[connected]` dans les logs).

Ordre de déploiement : market data, Agent, dashboard API, puis dashboard. Seul
`dodash-dashboard` est public ; il transmet `/api/*` au proxy privé par service
binding et sert le reste depuis le binding d'assets statiques. Le paquet Sites
reste généré et testé comme option de publication alternative. Le déploiement
peut être déclenché manuellement par `.github/workflows/ci.yml` après avoir
configuré l'environnement GitHub `production` et les secrets Cloudflare.

## Découpage des changements

Tout changement métier suit `Model → Review → Implement → Verify`. Les commits
utilisent Conventional Commits ; l'historique du dépôt conserve chaque jalon
exécutable.
