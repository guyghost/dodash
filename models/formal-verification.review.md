# Revue du modèle de vérification formelle (« Lean-as-Spec »)

Statut : APPROUVÉ POUR IMPLÉMENTATION

## Couverture exigée

| Cas / Propriété | Vérification Lean (`lake build`) | Conformité TS (`Vitest`) |
| --- | --- | --- |
| Présence de `sorry`, `admit`, `axiom` ou `unsafe` dans `.lean` | Refusé par Lean ou par le scanner d'hygiène | Testé par `scripts/verify-formal.test.mjs` |
| Invariant 2 : admission marché fraîche et bougie non dupliquée avant `computingIndicators` | Théorème inductif `SafeMachineState` | Traces nominales, périmées et bougie dupliquée |
| Invariants 3, 4, 5 : `canTrade`, risque approuvé, `clientOrderId` persisté et JWT `≤ 120s` avant `submittingOrder` | Théorème `submittingOrder_requires_full_chain` | Traces nominales, JWT expiré/trop long, permission révoquée |
| Invariants 6, 7 : `ORDER_OUTCOME_UNKNOWN` et arrêt pendant `submittingOrder` forcent `reconcilingOrder` | Théorèmes `unknown_outcome_reconciles` et `shutdown_in_flight_reconciles` | Traces d'issue inconnue, `STOP_REQUESTED` et `KILL_SWITCH_ENGAGED` en vol |
| Bornes de retries par phase (`schedule`, `marketData`, `authorization`, `execution`, `reconciliation`, `persistence`) | Théorèmes de garde `retry_respects_limit` | Traces d'épuisement exact des budgets |
| États stables `failed` et `halted` uniquement réinitialisables par `RESET` avec `canControl` | Théorème `terminal_states_absorbing_without_authorized_reset` | Traces `RESET` refusé puis autorisé |
| Priorité du `KILL_SWITCH_ACTIVE` sur toute autre règle (y compris réduction de position) | Théorème `kill_switch_always_rejects` | Vecteurs `BUY`/`SELL` réducteurs avec kill switch actif |
| Interdiction du short spot (`allowShort = false`) | Théorème `spot_short_never_approved` | Vecteurs `SELL` dépassant la position longue et `SELL` à découvert |
| Respect simultané des 6 garde-fous pour tout `APPROVED` non réducteur | Théorème `approved_non_reducing_satisfies_all_bounds` | Vecteurs aux bornes exactes (`=`, `+1`, `-1`) pour chaque limite |
| Exemption de liquidation/réduction (`isPositionReducingOrder`) | Théorème `position_reducing_exempts_exposure_and_cooldown_gates` | Vecteur `SELL` de clôture sous perte journalière max et cooldown actif |
| Ordre directionnel `stopLossPrice` / `takeProfitPrice` (`BUY` et `SELL`, bps et ATR borné) | Théorèmes `approved_buy_protection_order` et `approved_sell_stop_above_market` | Vecteurs bps simples et ATR clampés (`MAX_ATR_STOP_DISTANCE`, `MAX_ATR_TAKE_DISTANCE`) |
| Dérive entre code Lean et `oracle-vectors.json` | Exécution `dodash-oracle` dans `verify:formal` | Échec *fail-closed* si le JSON committé diffère de la sortie live |

## Contraintes imposées à l'implémentation

1. **Zéro impact sur les bundles Cloudflare Workers** : `models/formal/` ne doit
   ajouter aucune dépendance runtime à `@dodash/models`, `@dodash/risk` ou aux
   Workers (`apps/*`). La surface publique enregistrée dans
   `scripts/public-exports.json` reste strictement inchangée.
2. **Alignement arithmétique IEEE-754 ↔ Entiers mis à l'échelle** :
   En TypeScript, `packages/risk/src/risk.ts` opère en `number` IEEE-754 avec
   une tolérance `1e-12` sur la réduction de position et le short spot, tandis
   que Lean prouve sur `Int` exact. Les vecteurs de l'oracle doivent utiliser
   des quantités et prix entiers ou décimaux exacts (et tester explicitement les
   franchissements francs au-delà de `1e-12`), afin que la correspondance entre
   le modèle exact Lean et l'évaluation IEEE-754 soit bijective et déterministe.
3. **Scanner d'hygiène sans angle mort** :
   `scripts/verify-formal.mjs` doit supprimer les commentaires Lean (`-- ...` et
   blocs imbriqués `/- ... -/`) tout en ignorant les littéraux de chaînes avant
   de rechercher les mots-clés interdits (`sorry`, `admit`, `axiom`, `unsafe`),
   afin de ne ni déclencher de faux positif documentaire, ni laisser passer un
   `sorry` réel.
4. **Indépendance vis-à-vis de `pre-commit` et compatibilité Node pure** :
   - `models/formal/oracle-vectors.json` est versionné pour que `pnpm test` et
     `npm run verify:local` exécutent toujours les assertions de conformité
     Vitest même sur un poste dépourvu d'`elan`.
   - `pnpm verify:formal` exige `elan`/`lake`, recompile toutes les preuves,
     vérifie l'absence de dérive de `oracle-vectors.json` et force Vitest à
     consommer la sortie fraîche du binaire Lean.
   - En CI (`.github/workflows/ci.yml`), `pnpm verify:formal` s'exécute dans le
     job `verify` avec la version exacte de `models/formal/lean-toolchain`, sans
     interpoler d'entrée utilisateur dans un bloc `run:`.
5. **Ignorer `.lake/` dans Git** :
   Ajouter `.lake/` à `.gitignore` pour empêcher Biome, Git et `scan:secrets`
   d'indexer les artefacts C/binaires générés par Lake.

## Verdict

Le découpage respecte intégralement `AGENTS.md` : les preuves mathématiques
verrouillent les invariants que les tests unitaires ne peuvent qu'échantillonner,
l'oracle exécutable empêche toute divergence entre Lean et TypeScript, et le
runtime Cloudflare reste intact. **GO pour implémentation.**

## Amendement 2026-12-09 — Revue `DodashFormal.PaperProtection`

Statut : APPROUVÉ

| Cas / Propriété | Invariant | Théorème Lean (`DodashFormal.PaperProtection`) |
| --- | --- | --- |
| Monotonie croissante du stop-loss `long` | INV-PSP1 | `long_stop_monotonic` |
| Monotonie décroissante du stop-loss `short` | INV-PSP1 | `short_stop_monotonic` |
| Monotonie croissante du prix extrême `long` | INV-PSP1 | `long_extreme_monotonic` |
| Monotonie décroissante du prix extrême `short` | INV-PSP1 | `short_extreme_monotonic` |
| Priorité stricte du SL sur TP sur mèche post-entrée `long` | INV-PSP4 | `wick_sl_priority_long` |
| Priorité stricte du SL sur TP sur mèche post-entrée `short` | INV-PSP4 | `wick_sl_priority_short` |
| Neutralisation des mèches sur bougie d'entrée `long` (`close` entre `sl` et `tp`) | INV-PSP4 | `entry_candle_no_wick_exit` |

- **Hygiène & compilation** : `0 sorry`, `0 axiom`, `0 admit`, `0 unsafe`, compilation stricte avec `warningAsError = true` et vérification via `pnpm verify:formal`.
- **Périmètre** : aucune modification du runtime TypeScript ni de la surface publique (`scripts/public-exports.json`).
