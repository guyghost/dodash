# P0.3 — Contrôler la provenance des cycles paper hors ligne

[Contrat](../../models/paper-cycle-evidence.md) · [Revue](../../models/paper-cycle-evidence.review.md) · [Diagnostic P0.1/P0.2](paper-execution-audit-2026-12-19.md)

Le registre SQLite de l’agent conserve séparément l’origine, la décision, la confirmation et la clôture. Il ne change pas le prix ni la convention `IMMEDIATE`. Seule une version Cloudflare effectivement observée dans le Worker paper est recevable ; le SHA seul ne suffit pas. La version qui termine une reprise ne remplace jamais l’auteur du fill.

## Export d’une copie SQLite locale

Après migration locale, sur une **copie** du livre d’un seul agent, exporter en tableau JSON le résultat de la requête suivante. Le `LEFT JOIN` conserve les anciens cycles dépourvus de preuve. N’inclure ni configuration brute ni `artifacts_json`, `execution_json` ou identifiants de connexion.

```sql
SELECT c.cycle_id, e.evidence_json, COALESCE(s.pruned, 0) AS pruned
FROM dodash_cycles AS c
LEFT JOIN dodash_paper_evidence AS e ON e.cycle_id = c.cycle_id
LEFT JOIN dodash_paper_sessions AS s ON s.session_id = e.session_id
ORDER BY c.triggered_at, c.cycle_id;
```

Depuis la racine, avec un fichier `cycles.json` fourni localement :

```sh
pnpm --filter @dodash/models build
node apps/agent/scripts/paper-execution-audit.mjs --evidence cycles.json > rapport.json
```

Options : `--as-of 2026-12-19T12:00:00Z` (ou ms UTC ; par défaut horloge locale) et `--candles bougies.json`. Le second fichier contient un tableau de `{observationId, productId, start, intervalMs, open, high, low, close}`. `start` désigne le début de la bougie primaire en ms UTC. Conserver le même identifiant uniquement pour une relivraison de la même observation. Sans bougie, un contact n’est pas démontré. Aucune requête vers le Worker ni lecture d’un jeton.

## Lecture

- `coverage` compte les confirmations terminales retenues. Toujours lire `diagnostics` avec ce dénominateur : `LEGACY_CYCLE`, `INCOMPLETE_CYCLE` et `CONFLICTING_EVIDENCE` ne sont pas des fills attribués. Une preuve de version absente produit `UNKNOWN_VERSION`, deux auteurs distincts produisent `VERSION_CONFLICT`.
- `TRUNCATED` désigne une session dont le début n’est pas démontré ; `PRUNED` signale qu’au moins un parent a été purgé dans cette session. Sans valorisations de frontière indépendantes, les segments restent `PARTIAL` même si toutes les confirmations sont attribuées.
- Les tests synthétiques prouvent le fonctionnement de la jointure, pas la version déployée en production. L’ancienne archive du 13 décembre reste à 0/56 attribution. Aucun rattrapage historique automatique.

## Correspondance des tests

| Cas | Tests |
| --- | --- |
| C1 | `C1 métadonnées de version uniquement en mode paper` dans le [script](../../apps/agent/scripts/paper-execution-audit.test.mjs), `C1 UUID absent/invalide…` dans le [store](../../apps/agent/test/paper-cycle-evidence.test.ts), `V3 aucune propagation de version…` dans [P0.2](../../models/paper-execution-audit.test.ts) |
| C2 | `C2 mono/multi…` dans le store, `resets balances…` et `refuses reset…` dans [durabilité](../../apps/agent/test/paper-book-durability.test.ts) |
| C3 | `C3 protection de décision…`, `C3/C4 NO_ACTION…`, `C3/C4/C5 confirmation atomique…` dans le store et `C3 cycle NO_ACTION…` dans le [modèle](../../models/paper-cycle-evidence.test.ts) |
| C4 | `C4 relivraison…` dans le modèle, `rolls back a failed fill proof…` et `recovers a committed fill…` en mono/multi dans [reprise](../../apps/agent/test/paper-recovery.test.ts), migration et purge dans le store |
| C5 | `C5 SQLite → P0…` et `V1/V5 archive…` dans le script, tests `C5` du modèle et absence de fuite dans `C3/C4/C5 confirmation atomique…` |
