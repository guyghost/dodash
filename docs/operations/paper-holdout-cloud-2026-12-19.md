# P1.6b / P1.7b — Collecte privée Cloudflare et simulateur économique

**19 décembre 2026 : cron déployé, archives prospectives en attente.** Ne pas installer le LaunchAgent, ne pas déclencher de seconde collecte. Les quatre applications paper existantes n’ont pas été redéployées. Aucun lancement de campagne continue.

## Calendrier et surveillance

| Étude | Première tentative UTC | Dernière tentative UTC | Clé R2 privée |
|---|---|---|---|
| [P1.1b](../analysis/paper-breakout-holdout-2026-12-19.md) | 5 janvier 2027 00:00 | 15:55 le même jour | `v1/BREAKOUT.jsonl` |
| [P1.6](../analysis/paper-abc-holdout-2026-12-19.md) | 22 janvier 2027 00:00 | 15:55 le même jour | `v1/ABC.jsonl` |

Le [Worker privé](../../apps/agent/src/holdouts/worker.ts) `dodash-paper-holdouts`, version `261f2b44-f6b3-4406-8a4e-e2267fc1b5e3`, a publié `*/5 0-16 5,22 1 *`. L’heure 16 UTC est réservée au constat d’expiration et à la vérification, sans nouvelle requête marché. Le [filtre UTC](../../models/paper-holdout-cloud.ts) exclut les autres années. Cloudflare a confirmé la création de `HoldoutControlRoom` SQLite et le déploiement du déclencheur ; workers.dev et les prévisualisations sont désactivés, aucun domaine lié. Bucket `dodash-paper-holdouts-2027` privé, accès r2.dev désactivé, sans domaine personnalisé. L’exécution du cron futur et la disponibilité Hyperliquid ne sont pas encore observables.

**À vérifier dès le début de chaque fenêtre** dans Workers → `dodash-paper-holdouts` → Observability : étude, date UTC (`at` en ms), `code`, `sha256`. Aucun envoi d’alerte configuré. `SOURCE_UNAVAILABLE` attend le prochain réveil. `BUSY` indique un réveil concurrent. `COMPLETE` signifie que l’objet a été relu et validé ; comparer le SHA du journal au SHA exporté. `FAILED`, absence prolongée de logs ou contrôles corrompus : intervenir sans attendre 16 h. Les états `FAILED` et `HALTED` restent bloqués sans réinitialisation explicite ; aucune route publique de reset. Ne jamais supprimer un objet ou modifier les bornes pour débloquer le système. Une indisponibilité de la source pendant toute la fenêtre reste possible.

## Export et analyse manuelle

Après `COMPLETE`, depuis la racine, avec le compte Cloudflare autorisé, Bun et SWI-Prolog disponibles, exécuter `pnpm --filter @dodash/models build` puis `pnpm check`. Choisir une seule étude. Le téléchargement R2 et le rejeu peuvent attendre, contrairement à la capture. Le dossier de destination et le rapport doivent être nouveaux.

```sh
study=BREAKOUT  # ou ABC après le 22 janvier
case "$study" in
  BREAKOUT) archive="$HOME/dodash-holdout-20270105" ;;
  ABC) archive="$HOME/dodash-abc-20270122" ;;
esac
rapport="$archive.json"
d=$(mktemp -d)
pnpm exec cf r2 objects get "v1/$study.jsonl" --bucket-name dodash-paper-holdouts-2027 > "$d/archive.jsonl" &&
  bun --no-env-file packages/backtest/scripts/export-holdout.ts "$study" "$d/archive.jsonl" "$archive"
```

L’[exporteur](../../packages/backtest/scripts/export-holdout.ts) vérifie les octets, l’étude, le SHA, la grille et le manifeste, puis recharge les deux fichiers sans lancer la comparaison. Ne jamais choisir `simulation/`. Après succès, utiliser uniquement la commande de comparaison du guide lié dans le tableau, avec `archive` et `rapport` du même terminal. Les verdicts ne déploient rien.

## Arrêt, secours et retrait

En cas d’incident ou après janvier, retirer **uniquement** le cron de `dodash-paper-holdouts` dans Cloudflare → Settings → Triggers. Vérifier son absence et l’absence d’exécution en cours. Conserver bucket, états et preuves. Le cron est annuel même si le modèle rejette les autres années. Ne recourir à une commande de capture locale du guide concerné que si le cron est arrêté, aucune archive R2 n’existe et le créneau de collecte est encore ouvert. Ne pas confondre erreur d’autorisation et absence d’objet.

Pour reproduire la compilation sans publication : `pnpm check` à la racine, puis depuis `apps/agent/src/holdouts` lier si nécessaire `node_modules/wrangler` à `../../../node_modules/wrangler` (répertoire parent `node_modules` à créer), et utiliser `../../../../node_modules/.bin/cf deploy -m january --dry-run`. Sans ce mode la configuration ne contient pas de cron. Ne jamais déployer depuis la racine de l’application agent pour une collecte.

## Contrôles exécutés

- V1–V3 : [calendrier](../../models/paper-holdout-cloud.test.ts), [R2](../../apps/agent/test/paper-lab/holdout-r2.test.ts), [export](../../packages/backtest/test/holdout-cloud.test.ts), deux simulations complètes des comparateurs, roundtrips locaux avec SWI-Prolog. `FAILED` ne provoque pas de recapture. La transaction R2 porte sur un objet unique par étude, avec création conditionnelle.
- V4 Cloudflare : `dodash-paper-lab` version `897e3296-11a4-421f-99f7-edcd94d553e4`, 22:51 UTC. Deux refus 403 et deux vérifications authentifiées 200. Les clés sous `simulation/<version>/v1/` ont chacune reçu quatre séries de 4 808 bougies synthétiques. Création exclusive, tentative d’écrasement refusée, zéro nouvelle demande de série au deuxième passage. Téléchargement des deux objets et vérification indépendante des empreintes et marqueurs. La copie locale du secret a été supprimée ; expiration de l’accès à 23:11:23 UTC le 19 décembre. Le banc possède une liaison au bucket, le code restreint les sondes à son préfixe de simulation.
- [P1.7b](../../models/paper-abc-economic.md) : les [sondes Cloudflare](../../apps/agent/test/paper-lab/economic.ts) ont exercé l’allocateur et les protections réels sur cas synthétiques : vente breakout seule conservée pour A, omise pour B et C, confluence et réduction conservées, suivi adaptatif pour C uniquement. Aucun ordre envoyé. Le [rejeu local sans Vitest](../analysis/paper-short-entry-2026-12-19.md) retrouve deux fois les 19 196 lignes par bras : A +68,21 USD (0 omission), B +97,00 (60), C +119,85 (58). L’archive de décembre est descriptive. Ces chiffres ne constituent pas un résultat hors échantillon ni une validation des campagnes continues.
