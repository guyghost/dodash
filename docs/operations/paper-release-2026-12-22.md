# Paper — publication Cloudflare du 22 décembre 2026

[Tableau de bord paper](https://dodash-paper-dashboard.guyghost.workers.dev/) · [Code publié](https://github.com/guyghost/dodash/commit/41d9d3ab4840e4d8a0eb041d78d370b28e4e514d) · [Runbook](paper-deployment-runbook.md#10-le-book-survit-au-déploiement-2026-11-14)

## Versions et périmètre

| Worker | Version précédente | Nouvelle version, 100 % du trafic |
|---|---|---|
| `dodash-paper-agent` | `6a621450-4812-4bfb-8c2d-c24b6a816009` | `6771e34c-5d19-4289-8c04-a264471899cf` |
| `dodash-paper-dashboard` | `b61d088f-e856-40c3-b32e-1195d69d084d` | `52b626ae-ec0b-4494-96f3-17cdd66846eb` |

Le mode `paper` est indispensable : le déploiement manuel de production de `ci.yml` cible d’autres Workers. Les liaisons restent exclusivement paper. `LIVE_TRADING_ENABLED` et `HYPERLIQUID_PERP_TRADING_ENABLED` vérifiés à `false` sur la nouvelle version. Aucun changement de secret, de stratégie configurée ou de calendrier. Les services de données de marché et d’API du tableau de bord, inchangés, n’ont pas été redéployés.

## Vérifications et retour arrière

- `pnpm verify:push` réussi. Les versions ont été préparées en mode `paper` avec `cf deploy -m paper --dry-run --no-provision`, puis publiées avec `--prebuilt` après contrôle des noms et liaisons. Mise à jour différée des Durable Objects pour ne pas forcer leur redémarrage.
- Versions actives contrôlées via Cloudflare. Les quatre `/health` renvoient `ok`. HTML, CSS et JavaScript publics identiques aux ressources publiées. Les requêtes GET anonymes du tableau de bord paper sont prévues par `PUBLIC_READ_ONLY` ; ce n’est pas le contrat de production générale.
- `btc-usd--multi` et `p7-daily--multi` activés, portefeuilles présents, aucune erreur de restauration signalée. Derniers cycles observés : `NO_ACTION` à 16:15 UTC et 00:01 UTC respectivement. Le cycle quotidien précède la publication. Le routage Cloudflare ne prouve pas la version de chaque objet déjà en mémoire.
- Si incident, vérifier la version courante et la compatibilité des données persistées avant de réaffecter le trafic du seul Worker concerné à sa version précédente. Refaire les contrôles ci-dessus. Ne pas réinitialiser les livres ni forcer un arrêt/démarrage pour changer la version.

## Où retrouver les autres travaux ?

- [Démo A/B/C](paper-abc-dashboard-2026-12-19.md) : site synthétique indépendant, pas les positions des portefeuilles actifs.
- [Collecteur de janvier](paper-holdout-cloud-2026-12-19.md) : déjà déployé, ne pas dupliquer le cron. Le [pilote](paper-abc-dispatch-2026-12-20.md) reste distinct.
- [Comparaison des stops](../analysis/paper-stop-comparison-2026-12-21.md) et [répétition de mars](../analysis/paper-stop-campaign-2026-12-22.md) : scripts Node hors ligne, pas des déclencheurs Cloudflare. Aucun lancement de FAST_5, FAST_15 ou de la campagne de sept jours. La parité numérique sur cible et les autres preuves restent requises.
