# P1.7c — Reprise économique et banc Cloudflare, 19 décembre 2026

**C1 et C2 exécutés ; C3 non armé.** Le [protocole](../../models/paper-abc-continuous.md) et sa [revue](../../models/paper-abc-continuous.review.md) séparent la validation synthétique du pilote. Aucun calendrier de campagne, accès au marché, appel de courtage ou accès aux [archives de janvier](paper-holdout-cloud-2026-12-19.md) dans le banc. L’événement `ARM` est refusé. Les dates de février restent une proposition, pas une tâche programmée.

## C1 — Contrôles locaux

Depuis la racine, dépendances verrouillées installées, Node 22.23.3 et SWI-Prolog disponibles :

```sh
pnpm check
pnpm --filter @dodash/models test paper-abc-continuous
pnpm --filter @dodash/backtest test test/parity-replay.test.ts test/abc-book.test.ts
node packages/backtest/scripts/paper-abc-economic.mjs --incremental
ABC_LAB_PROOFS=1 pnpm --filter @dodash/agent test test/abc-lab --silent=false --reporter=verbose
```

- V1 : [contrôles purs](../../models/paper-abc-continuous.test.ts) et [machine](../../models/paper-abc-continuous.machine.test.ts) : dates, mode, versions, absence d’armement, dernière clôture sans liquidation.
- V2 : le [pas économique](../../packages/backtest/scripts/abc-book.ts) réutilise le moteur de chaque poche. La [preuve](../../packages/backtest/scripts/abc-book-proof.mjs) compare chaque ligne, les omissions et les statistiques par actif au rejeu intégral, lui-même rapproché des études gelées. Deux passes sur décembre, dont la seconde désérialise chaque sauvegarde JSON. Les empreintes de la suite des états concordent aux 4 799 clôtures par bras. Ce n’est pas un rejeu SQLite de décembre. Le [refus de risque synthétique](../../packages/backtest/test/abc-book.test.ts) complète l’archive sans refus. Les cinq études short-entry, combined, atr-trailing, time-exit et break-even ont été reproduites hors versions de sources ; la configuration partagée extraite change aussi l’empreinte agent. Les deux comparateurs de janvier ont été testés sur données de contrôle uniquement.
- V3 : [machine](../../models/paper-abc-continuous.machine.test.ts) et [SQLite](../../apps/agent/test/abc-lab/journal.test.ts) : raccord OHLCV, doublon, absence, échéances, panne d’un bras, concurrence, résultat incertain, preuve partielle, rollback, STOP, reprise à froid et garde RESET. Le journal n’expose aucune commande de réarmement.

| Bras | Décisions par passe | Opérations | Omissions | Pic JSON par livre (octets) | Net historique USD |
|---|---:|---:|---:|---:|---:|
| A | 19 196 | 718 | 0 | 84 851 | +68,21 |
| B | 19 196 | 516 | 60 | 84 855 | +97,00 |
| C | 19 196 | 504 | 58 | 84 860 | +119,85 |

## C2 — Exécution distante isolée

V4 : `dodash-paper-abc-lab`, source `222fb73`, version testée `99aff0e7-e2c1-4298-8bf0-31bde3654c39`. Un [Worker](../../apps/agent/test/abc-lab/worker.ts) avec son propre Durable Object SQLite par version, sans déclencheur ni liaison R2. Deux refus HTTP 403 (sans jeton, puis corps non vide) et cinq réponses 200. Chaque appel reconstruit la machine et relit SQLite, sans forcer une éviction physique du DO. Les [16 calculs Tau](../../apps/agent/test/abc-lab/indicators.ts) sur données synthétiques concordent avec les références SWI locales, sans arrondi. Les traces et les livres renvoyés ont été vérifiés contre les empreintes locales de la [sonde](../../apps/agent/test/abc-lab/probe.test.ts).

| Appel | Décisions / opérations cumulées | CPU DO (ms) | Durée DO (ms) | Lignes lues / écrites | Taille SQLite (octets) | SHA-256 livres, préfixe |
|---|---:|---:|---:|---:|---:|---|
| Ouvertures | 12 / 5 | 5 188 | 6 425 | 62 / 40 | 577 536 | `bd6e124eaf4b` |
| Règlements | 24 / 10 | 2 633 | 3 175 | 71 / 21 | 602 112 | `b154ec0e0d77` |
| Sorties | 36 / 20 | 2 771 | 3 350 | 96 / 36 | 626 688 | `5c58f7b200d3` |
| STOP | 36 / 20 | 17 | 41 | 83 / 1 | 626 688 | `5c58f7b200d3` |
| Réveil après STOP | 36 / 20 | 19 | 22 | 81 / 0 | 626 688 | `5c58f7b200d3` |

Les 20 opérations sont dix admissions et dix règlements simulés. A admet les SHORT ETH et XRP ; B et C les omettent. Les trois admettent le LONG SOL. Le test injecte une absence de réveil et constate `LAG_LIMIT` ; il ne met pas en place une alerte indépendante. CPU et durée : événements `jsrpc` de Cloudflare Observability. Taille et lignes : API SQLite, pas une facture.

**Fermeture vérifiée :** redéploiement sans workers.dev ni prévisualisation (`67019c3b-6c69-4940-8146-4bc62ad08ca2`), retrait du secret temporaire `LAB_ACCESS` et suppression de sa copie locale. Version privée finale `e7914e7b-32b6-4e7a-9b94-8e55d505bd97`, sans domaine. Pour reconstruire sans publier, depuis `apps/agent/test/abc-lab`, créer `node_modules` si nécessaire, y lier `wrangler` à `../../../node_modules/wrangler` puis lancer `../../../../node_modules/.bin/cf deploy --dry-run`. Ne jamais employer le déploiement standard de l’agent. Toute nouvelle ouverture du mode `probe` exige un accord et un jeton temporaire selon les [règles du banc](../../models/paper-cloudflare-lab.md).

## Avant C3

À titre d’ordre de grandeur, un premier lot puis 8 063 fois la moyenne des deux suivants donneraient environ 21 791 secondes CPU DO, 230 000 lignes écrites et 190 Mio SQLite. Seulement deux incréments observés, avec des opérations à chaque clôture : projection fragile, ni plafond ni devis. Les contrôles de comptage exhaustif sont réservés aux trois lots de test. Ne pas les reprendre dans une boucle durable.

Le pic mémoire distant ne figure pas dans les événements disponibles. La taille maximale de l’état sérialisé du banc est de 390 871 octets, distincte de la mémoire d’exécution. Un échantillonnage local du tas Node toutes les 10 ms dans le processus Vitest du test complet (sonde et oracle) a atteint 334 329 648 octets ; ce chiffre n’est pas transposable à un isolate Cloudflare. Avant C3 : profiler la mémoire et la charge sur une série plus longue, valider les quotas et le coût du compte, vérifier la surveillance externe et le canal STOP privé, examiner le manifeste et le transport marché, puis obtenir une autorisation explicite. Aucun résultat de rentabilité prospective à ce stade.
