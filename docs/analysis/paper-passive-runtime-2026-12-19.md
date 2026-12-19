# P0.4 — Exécution paper à la clôture suivante (19 décembre 2026)

[Modèle PR1–PR5](../../models/paper-passive-order.md) · [Revue](../../models/paper-passive-order.review.md) · [Diagnostic initial](paper-execution-audit-2026-12-19.md).

Implémentation locale, sans déploiement ni activation. L’absence de convention conserve `IMMEDIATE`. L’option `NEXT_PRIMARY_CLOSE` est réservée au paper 5 min `LIMIT_PASSIVE`, avec `positionAware`, hors exposition cible. Le démarrage d’une nouvelle campagne ne doit pas effacer une position ou une réservation. Les ordres MARKET ne passent jamais par le résolveur des limites.

## Observation et reprise

- À la clôture de décision T, l’admission conserve les faits, la protection et la réserve dans `dodash_passive_orders`. Le parent reste `ORDER_PENDING`, sans débit ni `completed_at`. Avant T+5 min le réveil attend. Une bougie absente à échéance déclenche des reprises bornées ; une observation ambiguë ne doit pas être remplacée par une autre bougie.
- Le règlement de la seule bougie `[T,T+5 min[` précède la nouvelle décision. Le registre, le parent, l’ordre, la preuve P0.3 et, en cas de fill, le solde absolu versionné `dodash_passive_books` sont écrits dans la même transaction. Le livre est réhydraté avant réutilisation. Une réduction protectrice conserve sa propre clé ; elle est soumise au risque et aux permissions.
- Le dashboard distingue le déclenchement, l’exécution et la sauvegarde. `passive.settled` est émis après commit, avec l’identité du parent et son heure effective. La télémétrie reste indicative : en cas d’interruption, le journal SQLite fait foi. Pour l’audit hors ligne, voir [la procédure P0.3](paper-cycle-evidence-2026-12-19.md).

## Cas vérifiés

| Invariant | Tests nommés et portée |
| --- | --- |
| PR1 | `configuration.test.ts` (« convention passive de campagne »), `portfolio-session.test.ts` (restauration), `passive-store.test.ts` (« admission atomique, collision et réponse perdue », « archive »). Deux entrées XRP/SOL sans contact expirent. Pour la sortie XRP, le stop réel manque : refus `MISSING_PRIOR_STOP`. L’expiration avec un stop hypothétique non atteint est un test, pas une reconstruction du trade. |
| PR2 | `paper-passive-order.test.ts` (« touch or favorable gap »), `passive-store.test.ts` (« bougie unique à minuit », « renfort, réduction, inversion »), `trading-cycle.machine.test.ts` (« bloque après épuisement »), `passive-agent.test.ts` (« vrai réveil avant la déduplication »). La mèche antérieure au fill n’arme pas le stop. |
| PR3 | `passive-store.test.ts` (« stop déjà actif prioritaire », « contrôle durable »), `interpreter.test.ts` (« PRIOR_STOP traite la réduction unique », refus et inversion), `passive-agent.test.ts` (« annule au double contact ») en mono et multi. |
| PR4 | `paper-passive-runtime.test.ts` (« réduction, inversion, exposition au pire prix »), `paper-passive-runtime.machine.test.ts` (« rapprochement obligatoire »), `passive-agent.test.ts` (« réservation concurrente », « interruption entre commit SQL et état SDK », « révision plus récente », « interdit le reset »), `passive-store.test.ts` (« preuve falsifiée », rollback et purge), `paper-cycle-evidence.test.ts` (« la purge retire seulement les preuves »). |
| PR5 | Cas `PR5` de `paper-cycle-evidence.test.ts`, `paper-execution-audit.test.mjs`, `telemetry.test.ts`, `pnl-history-sqlite.test.ts`, `dashboard-api.test.ts` et `App.test.tsx`. Vecteurs Lean et conformité TypeScript de la machine mère. Le rapport CLI de l’archive reste identique octet pour octet. |

## Reproduction locale

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models test
pnpm --filter @dodash/models build
pnpm --filter @dodash/agent test test/passive-store.test.ts test/passive-agent.test.ts
pnpm verify:formal
pnpm lint && pnpm check && pnpm test
node apps/agent/scripts/paper-execution-audit.mjs --archive docs/analysis/evidence-paper-2026-12-13
```

## Avant activation : P0.5 / PP6

Comparer sur un flux commun décisions, réservations, expirations, frais, soldes, protections et temps effectifs. Isoler les écarts MARKET (ouverture suivante du rejeu contre prix de décision de l’agent) et les refus de risque. Une traversée OHLC ne garantit ni liquidité ni priorité dans le carnet. Aucun PnL corrigé ni gain de rentabilité ne se déduit des trois cas isolés.
