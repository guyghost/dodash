# P1.7d/e — Démo publique du comparateur A/B/C

[Ouvrir la démo](https://dodash-paper-abc-dashboard.guyghost.workers.dev/) · [Comparateur](../../models/paper-abc-dashboard.md) · [Incidents](../../models/paper-abc-monitor.md)

Version Cloudflare `c8d2cc8d-30a2-4821-9b46-2654407ccdc7`, application `3465b26`. Le Worker `dodash-paper-abc-dashboard` sert uniquement HTML, JS et CSS. Aucun agent, secret, ordre réel, accès marché ou historique privé. Ni le cockpit actif, ni le banc C2, ni les collectes de janvier ne sont concernés. Cette page ne remplace pas la surveillance indépendante ou le STOP privé requis pour C3.

## Lecture et vérification

- Données synthétiques SWI-Prolog et moteur économique incrémental, 144 lots de cinq minutes. Les trois premiers reprennent le contrôle C2. Chaque portefeuille part de 40 000 USD. Les 96 premières clôtures sont visibles initialement, les 48 suivantes servent aux reprises. Les résultats ne mesurent pas la rentabilité future.
- Le curseur limite la période commune. La légende met une courbe en évidence ; la sélection d’actif n’affecte pas le total. Les propositions filtrées ne sont pas des transactions. Les signaux ne prouvent pas un PnL par stratégie.
- Parcours vérifié dans le navigateur sur Cloudflare : 08:00 UTC → retard 5 puis 15 min → désynchronisation (zéro tableau) → rétablissement à 08:20 → arrêt en lecture seule → réinitialisation à 08:00. Journal limité à 20 événements dans l’onglet, jamais envoyé. Le rechargement efface la simulation.
- Largeurs vérifiées : 320, 768 et 1 440 px. Curseur au clavier et filtre ETH-USD testés. Aucun trafic supplémentaire pendant le parcours. Ressources publiques identiques au build ; `connect-src 'none'`, GET `/api/status` et POST `/api/commands` → 404, POST `/` → 405. Aucun secret ni référence à un autre Worker.

## Reproduire le build isolé

Depuis la racine, dépendances du dépôt installées, Node ≥ 22.15 et SWI-Prolog pour la régénération optionnelle :

```sh
pnpm check
node packages/backtest/scripts/generate-abc-demo.mjs
git diff --exit-code -- apps/dashboard/src/abc/demo.json
pnpm --filter @dodash/models test paper-abc-dashboard paper-abc-monitor
pnpm --filter @dodash/dashboard test test/abc-demo.test.tsx
pnpm --filter @dodash/dashboard build:abc
CF="$PWD/node_modules/.bin/cf"
cd apps/dashboard/abc-demo
"$CF" deploy dist --dry-run
```

Avant toute publication autorisée, vérifier `.cloudflare/output/v1/workers/default/worker.config.json` : uniquement ce nom, `workersDev: true`, `previewUrls: false`, `assets.notFoundHandling: none`, sans liaison. Inspecter les trois ressources et `_headers`, puis utiliser `"$CF" deploy --prebuilt` depuis ce même dossier. Ne pas utiliser le déploiement habituel du dashboard. Pour retirer le lien, désactiver uniquement le sous-domaine workers.dev de `dodash-paper-abc-dashboard` dans Cloudflare et vérifier l’inaccessibilité de la page.
