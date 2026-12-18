# Planification des réveils de cycle — alignement sur la grille et décision manquée

Statut : normatif (2026-09-28).

## 1. Constat

`scheduleEvery(intervalSeconds)` du SDK `agents` re-programme l'échéance
suivante à `fin d'exécution + intervalle` : l'heure de réveil dérive d'environ
50 s par jour (16:54:58 le 19-09 → 06:01:54 le 28-09). Pour une politique
`ONE_DAY` à fraîcheur 2 h, la fenêtre de décision est `[00:00, 02:00[` UTC et ne
contient que deux réveils ; la dérive déplace le premier réveil de 1 à 59 min
après la clôture selon la semaine.

## 2. Résolution pure

```ts
resolveCycleSchedule(intervalSeconds) →
  | { kind: "cron"; expression: string; intervalSeconds }
  | { kind: "interval"; intervalSeconds }
```

- `cron` si `intervalSeconds` est un entier multiple de 60 qui divise 86 400 ;
  décalage `SCHEDULE_OFFSET_MINUTES = 1` si `intervalSeconds ≥ 600`, sinon 0
  (laisser Coinbase publier la bougie close ; sous 10 min, le décalage
  minute n'a pas de sens).
  - 60 → `* * * * *` ; 300 → `*/5 * * * *` ;
    600 → `1,11,21,31,41,51 * * * *` ;
    900 → `1,16,31,46 * * * *` ; 1 800 → `1,31 * * * *` ; 3 600 → `1 * * * *` ;
    21 600 → `1 */6 * * *` ; 86 400 → `1 0 * * *`.
- `interval` sinon (comportement actuel, `scheduleEvery`).

`AgentScheduleState` devient `{ id, intervalSeconds, kind, expression? }`. Un
état legacy sans `kind` est traité comme `interval` et ré-armé au prochain
passage en `scheduling` (effet `ensureSchedule`, idempotent) : l'ancienne
planification est annulée avant la nouvelle.

## 3. Décision manquée

Pour un cycle déclenché à `T` avec granularité `D` et fraîcheur `S` :
`decisionCandleClosedAt = floor(T / D) × D`. La décision est **manquée** quand
le cycle se termine avec `T − decisionCandleClosedAt > S` et
`lastDecisionCandleClosedAt < decisionCandleClosedAt` (ou nul). Effet : un
événement télémétrie `decision.missed` (schéma 3, `outcome =
DECISION_WINDOW_MISSED`, `errorCode` = dernière erreur du cycle) et une
notification opérateur `DECISION_WINDOW_MISSED`, une seule fois par bougie :
`lastMissedDecisionCandleClosedAt` est persisté par produit et normalisé à
`null` à la restauration. L'événement est une projection ; il ne change aucune
transition. Les champs de valorisation restent identiques à ceux du
cycle terminé, y compris les valeurs nulles et le masque de présence. La
clôture de la bougie manquée est portée par le log structuré
`decision_window_missed`, jamais par `valuationObservedAt`.

Amendement 2026-10-07 — instant d'évaluation. La fermeture de fenêtre est
évaluée à l'instant `N` où le cycle se termine (`N ≥ T`), pas à `T` :
`windowClosed = N − decisionCandleClosedAt > S`. Un réveil horaire qui reprend
un cycle déclenché plus tôt (retry en attente, `triggerAlarm = true` sur une
machine hors `waiting`) garde l'identité `T` du cycle repris ; évaluer à `T`
retardait l'alerte d'un réveil complet (constat AE : `decision.missed` à 03:01
pour des échecs clos à 02:01). Le cycle repris clos à 02:01 signale donc la
bougie de 00:00 dès 02:01. `resolveMissedDecision` reçoit `completedAt = N`,
**obligatoire** : un appelant ne peut pas retomber silencieusement sur `T`.

## 4. Décalage inter-produits (amendement 2026-10-07)

Sur un réveil de grille (`scheduledTick` uniquement : ni `runNow` HTTP, ni
alarme de retry), les produits actifs d'un portefeuille sont exécutés
séquentiellement ; avant le produit actif de rang `k ≥ 1`, le runtime attend
`PORTFOLIO_PRODUCT_STAGGER_MS = 2 000` (un produit désactivé n'ajoute aucune
attente) puis relit l'état. Les bougies de décision ne passent plus par
Coinbase (amendement marché 2026-11-14), donc l'écart de 8 s n'est plus
utile. Les deux secondes restent pour que les quotes Coinbase d'exécution
de BTC et d'ETH, lues seulement au moment de placer un ordre, ne partent
pas dans la même seconde. Aucune transition, aucune politique ni intervalle
ne change ; `T` de chaque produit est l'instant réel de son déclenchement.
Les alarmes de retry ne sont pas décalées (`market-retry-schedule.md` §3).
Le runtime journalise `portfolio_product_stagger`.

## 5. Invariants

1. L'alignement ne modifie ni l'intervalle configuré ni la politique validée.
2. Un réveil aligné et un réveil legacy ne coexistent jamais pour la même
   instance.
3. Une décision manquée est signalée une fois, au plus tard au premier cycle
   terminé après la fenêtre — y compris un cycle repris clos après la fenêtre.
4. Aucune décision de trading n'est prise à partir de l'alerte.

## 6. Vérification requise

- Table d'expressions ci-dessus ; 90 s et 7 s → `interval`.
- Ré-armement legacy → cron : ancienne planification annulée, nouvelle persistée.
- Décision manquée : émise à 03:00 après échecs 00:00 et 01:00 ; non émise si
  une décision existe pour la bougie ; une seule émission par bougie ; aucune
  émission pendant la fenêtre ; cycle repris (`T` = 00:01) clos à 02:01 →
  émise à 02:01 avec `completedAt`.
- Décalage : sur un réveil de grille à deux produits, le premier n'attend
  pas et le second attend 2 s ; un réveil de retry n'attend pas.

## Amendement 2026-12-18 — Alignement quotidien `ONE_DAY` et non-redondance des réveils

Statut : normatif (2026-12-18).

### Constat mesuré

Sur l'instance paper `p7-daily--multi` (`timeframe = "ONE_DAY"`, `strategyIds = ["target-exposure"]`, `maxMarketStalenessMs = 7 200 000`), la configuration initiale utilisait `intervalSeconds = 3 600` (`1 * * * *`). Entre le 15 déc. 20h01 et le 17 déc. 21h01 (Paris), les 8 évaluations de clôture quotidienne (`00:01 UTC`) ont toutes réussi (`NO_ACTION`), mais **131 cycles horaires sur 200** ont échoué en `FAILED` (`MARKET_SOURCES_EXHAUSTED`, `retryable = false`) dès qu'un actif variait de plus de `MAX_TICKER_DIVERGENCE_BPS = 100` (`±1 %`) par rapport à la clôture `00:00 UTC` (`TICKER_INCOHERENT` sur Hyperliquid et dYdX, non retryable hors fenêtre de 2 h). Ces 23 réveils horaires redondants ne peuvent jamais produire de nouvelle décision après `00:01 UTC` (`isDuplicateDecisionCandle`), saturent `/cycles` et `/pnl` en `FAILED` et vident `equityCurve`.

### Règle de planification `ONE_DAY`

- Un profil `ONE_DAY` dont la décision porte exclusivement sur la clôture quotidienne UTC (dont `p7-daily--multi` / `TARGET_EXPOSURE`) doit configurer `intervalSeconds = 86 400`, que `resolveCycleSchedule(86_400)` résout déjà en `{ kind: "cron", expression: "1 0 * * *", intervalSeconds: 86_400 }` (un réveil par jour à `00:01 UTC`).
- Les reprises sur erreur marché transitoire à `00:01 UTC` restent assurées dans la fenêtre `[00:00, 02:00[` UTC par l'alarme dédiée `retryTick` (`models/market-retry-schedule.md`), indépendamment de `intervalSeconds`.
- Aucune modification de `MAX_TICKER_DIVERGENCE_BPS` (`INV-I2` intact), de `maxMarketStalenessMs` (`7 200 000` ms) ni de `tradingCycleMachine` (preuves Lean 4 intactes).

### Invariants ajoutés

5. **Non-redondance `ONE_DAY`** — un profil `ONE_DAY` aligné sur la clôture quotidienne utilise `intervalSeconds = 86 400` (`1 0 * * *`) ; aucun réveil horaire hors clôture n'est programmé pour compenser des reprises déjà couvertes par `retryTick`.
6. **Préservation du carnet au ré-armement** — le passage de `3 600` à `86 400` sur une instance existante passe par `stop` puis `start` sur les mêmes produits, ce qui conserve le carnet paper et le watermark de décision (`applyPaperBookCommand START`) sans `/reset`.

### Vérification requise (amendement 2026-12-18)

- `resolveCycleSchedule(86_400)` renvoie `{ kind: "cron", expression: "1 0 * * *", intervalSeconds: 86_400 }`.
- `apps/agent/scripts/p7-daily-multi.config.json` est validé par `parseMultiProductAgentConfiguration` avec `timeframe === "ONE_DAY"`, `intervalSeconds === 86_400`, `maxMarketStalenessMs === 7_200_000`, et `resolveCycleSchedule(intervalSeconds).expression === "1 0 * * *"`.
- Sur échec transitoire à `00:01 UTC`, `planMarketRetry` planifie un `retryTick` dans la fenêtre de 2 h indépendamment de `intervalSeconds = 86_400`.
