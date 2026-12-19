# Collectes de janvier et banc Cloudflare — 19 décembre 2026

**Mise à jour P1.6b : [collecte Cloudflare programmée](paper-holdout-cloud-2026-12-19.md). Ne pas installer le LaunchAgent en parallèle.** Ce document décrit la phase locale et les deux premières versions du banc, antérieures à la liaison R2. Les commandes de comparaison restent manuelles.

## P1.6a — poste macOS

Le [planificateur](../../models/paper-holdout-schedule.md) utilise les mêmes chemins que les guides [BREAKOUT](../analysis/paper-breakout-holdout-2026-12-19.md) et [ABC](../analysis/paper-abc-holdout-2026-12-19.md). Les fenêtres automatiques sont le 5 et le 22 janvier 2027, de 00:00 UTC inclus à 16:00 UTC exclu. Après expiration, pas de nouvelle requête automatique ; une preuve complète reste vérifiable. Aucune garantie de rétention par la source.

Préparer depuis la racine avec les dépendances verrouillées installées, Bun et SWI-Prolog disponibles. Conserver le dépôt et les exécutables aux mêmes chemins. Ces commandes génèrent et vérifient le fichier, sans installation :

```sh
pnpm check
job=$(mktemp -d)/com.dodash.holdout.plist
bun --no-env-file packages/backtest/scripts/holdout-schedule.ts plist > "$job"
plutil -lint "$job"
```

**Après autorisation séparée seulement**, vérifier que le label `com.dodash.holdout` est libre. Pour l’installation utilisateur depuis le même terminal, copier le fichier sans écraser un plist existant dans `~/Library/LaunchAgents/`, puis charger avec `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.dodash.holdout.plist"`. Le premier réveil est immédiat, puis toutes les cinq minutes. Garder la session ouverte, le Mac éveillé et le réseau disponible. Vérifier les journaux au début de chaque fenêtre ; un Mac arrêté ne se réveille pas sur commande de ce job.

```sh
bun --no-env-file packages/backtest/scripts/holdout-schedule.ts status
```

`status` lit le dernier contrôle sous verrou et ne vérifie pas que le job est chargé : vérifier aussi `launchctl print "gui/$(id -u)/com.dodash.holdout"`. `tick` déclenche les deux contrôles et peut contacter la source après échéance de début. `stop ABC` ou `stop BREAKOUT` suspend une étude ; `reset ABC` ou `reset BREAKOUT` après diagnostic la remet en attente sans effacer l’empreinte. Dernier état atomique sous `~/.dodash-holdout/` ; `at` en millisecondes UTC.

- `SOURCE_UNAVAILABLE` : attendre le prochain réveil. `BUSY` persistant : vérifier l’absence de processus, inspecter le verrou et toute écriture interrompue avant intervention. `FAILED` : contrôler chemins, droits, horloge, build et intégrité ; ne pas effacer le journal ni une archive partielle. Un défaut de stockage peut empêcher la persistance du statut : vérifier également le code de sortie.
- `COMPLETE` : conserver l’archive et ses deux fichiers intacts, passer directement au comparateur du guide concerné. Ne pas recapturer. Si le job est indisponible et la cible absente, employer la procédure manuelle après clôture, sans changer les dates.
- Après les études, décharger uniquement ce job avec `launchctl bootout "gui/$(id -u)/com.dodash.holdout"`, puis retirer son seul plist après vérification. Conserver les preuves et contrôles.

Couverture : [machine et effets V1–V3](../../models/paper-holdout-schedule.machine.test.ts), [intégration V1–V4](../../packages/backtest/test/holdout-schedule.test.ts), deux simulations complètes, tests des deux chargeurs et `plutil -lint`. Aucune installation pendant la vérification.

## Cloudflare — tests synthétiques P1.6a et P1.7a

Le [banc](../../models/paper-cloudflare-lab.md) est indépendant du déploiement `-m paper`. Son [Worker](../../apps/agent/test/paper-lab/worker.ts) n’a ni cron ni liaison de marché, de courtage ou de production. Un Durable Object `PaperLab` distinct par version stocke les fixtures SQLite. Aucune donnée prospective. Les écritures et la reprise ont été testées sur Cloudflare ; les chemins macOS, le plist et la capture de réponses simulées complètes sont testés localement.

- Version 1 `34a46809-e90d-43fb-998d-853622932ee2` : refus d’un POST vide présenté sous forme de flux. Ne pas la restaurer comme version fonctionnelle.
- Version 2 `d2f4a660-1263-429a-b329-97966ad49c3c`, tag `lab-d40c12c`, vérifiée à 22:36 UTC. Sans secret et avec corps non vide : 403. Deux POST authentifiés : 200, même version et `SIMULATION_ONLY`. Chaque calendrier simule une indisponibilité puis une capture validée sans doublon. Premier appel : 0 → 2 lots, trois bras, 24 décisions. Deuxième : 2 → 2 lots, 24 décisions. Les [sondes](../../apps/agent/test/paper-lab/probes.ts) exigent la barrière des trois bras, le rollback avant commit et la réconciliation après commit incertain.
- Accès de test valable jusqu’au 19 décembre 2026 à 22:54:14 UTC, copie locale du secret supprimée. L’expiration ferme l’accès, elle ne supprime ni le Worker ni ses données synthétiques. En cas d’incident, désactiver uniquement la route workers.dev de `dodash-paper-lab` depuis Cloudflare. Aucune action sur les autres Workers.

Pour reconstruire sans publier, depuis la racine après `pnpm check` :

```sh
cf="$PWD/node_modules/.bin/cf"
cd apps/agent/test/paper-lab
mkdir -p node_modules
# cf recherche le serveur de build dans le projet imbriqué ; réutiliser Wrangler verrouillé de l’agent.
test -d node_modules/wrangler || ln -s ../../../node_modules/wrangler node_modules/wrangler
"$cf" deploy --dry-run
```

Pour une future version autorisée : contrôler le compte et la version courante, le nom, `previewUrls: false`, les liaisons `LAB`, `VERSION` et, depuis P1.6b, `ARCHIVE` (sondes limitées par le code au préfixe `simulation/`) et l’absence de cron. Utiliser le même répertoire, `cf deploy --prebuilt` avec `--secrets-file` privé hors dépôt, clé `LAB_ACCESS` de forme `expiration_epoch_ms:jeton_hex_64` aléatoire, durée ≤ 1 h. Ne jamais passer le secret en argument ou en URL. Tester `POST /verify` sans corps avec `Authorization: Bearer <jeton>` deux fois sans redirection, comparer le numéro de version, puis supprimer la copie temporaire. Ne pas lancer le workflow standard.

Le [coordinateur P1.7a](../../models/paper-abc-parallel.md) refuse tout autre mode que la simulation. Ses [tests V1–V3](../../models/paper-abc-parallel.machine.test.ts) et le [journal](../../apps/agent/test/paper-lab/journal.ts) valident la synchronisation, pas l’exécution économique. Le [rejeu P1.7b](paper-holdout-cloud-2026-12-19.md) vérifie la fidélité économique hors Vitest, mais pas encore celle de campagnes continues. Les décisions factices `HOLD` et `RISK_REFUSED` ne sont ni des transactions ni des résultats financiers.
