# P2.1a — Relais privé de surveillance des stops, 22 décembre 2026

**Version dormante, sans collecte ni déclencheur.** [Protocole](../../models/paper-stop-cloud.md) · [Revue](../../models/paper-stop-cloud.review.md) · [Mesures locales](../analysis/evidence-paper-stop-cloud-2026-12-22.json). La [publication des applications paper](paper-release-2026-12-22.md) est distincte.

## V1 — Modèle

Les [tests du cœur](../../models/paper-stop-cloud.test.ts) vérifient les trois changements de protection, le plafond de 240 réservations par actif dont 80 partagées, les contacts, les clôtures, l’absence de publication et les courses entre réservation, publication et réponse. Les [tests de l’acteur](../../models/paper-stop-cloud.machine.test.ts) vérifient la parité, les veto et la non-réutilisation. La limite du relais historique reste de deux bougies. Le nouveau relais s’arrête après quatre, sans forcer une sortie.

## V2 — Bundle sous workerd local

Le [banc](../../apps/agent/test/stop-cloud/workerd-relay.mjs) injecte les événements par RPC Miniflare. Le [calcul de C](../../apps/agent/test/stop-cloud/fixture.mjs) sur douze pas synthétiques sous Node 22.23.3 donne la première publication SOL LONG et le témoin BTC à plat. Les trois actualisations de stop, les carnets et les incidents sont construits. ETH et XRP sont des copies techniques de la position SOL, pas des décisions du moteur.

| Cas | Résultat |
|---|---|
| SOL | 370 événements, 182 réservations distinctes, 181 échantillons FAST_5 et 61 FAST_15. La dernière lecture est lente uniquement après le premier contact rapide. |
| Reprise SOL | Deux créneaux à 5 s manqués (+400 et +405 s), dont un à 15 s. Aucun rattrapage. Contacts à +1 000 et +1 005 s sous la révision 15. |
| BTC | Quatre publications à plat et fin sans aucune lecture. |
| ETH | Réservation en vol au redémarrage : résultat tardif refusé, arrêt `LOST`, une tentative consommée. |
| XRP | `STOPPED` persistant, une tentative consommée. |

Trois redémarrages complets du runtime sur stockage temporaire : reprise, vérification des états terminaux puis refus du préfixe SOL altéré sans impact sur BTC. Contrôle du nombre de clés distinctes en SQLite, comparaison de chaque état avec Node, vérification Python des créneaux et de l’empreinte, rejeu identique. Les résultats évaluent la surveillance, pas la rentabilité, la ponctualité en temps réel ni la parité du moteur C sous workerd.

## V3 — Publication privée

Source `b707ce2`, SHA-256 de `worker.js` : `c613931b1e81825244b966a6e53930896cf33438989a0a8b6355a99e72f2f32e`. Après validation locale, publication du bundle préconstruit le 22 décembre à 16:56 UTC. Worker `dodash-paper-stop-cloud`, version `46f83841-509b-46ba-a848-eaa539203e5d`. Vérification par le plan de contrôle Cloudflare, sans requête applicative distante : aucun domaine, workers.dev et prévisualisations désactivés, aucune cible déployée, seule liaison `STOP_CLOUD` vers son propre Durable Object SQLite. Un seul Worker ajouté ; dates de déploiement des 40 autres inchangées. GET et POST refusés localement (403) avant création d’instance. Les tests de reprise ne sont pas des écritures sur Cloudflare distant.

Aucun lien avec les portefeuilles, aucune alarme, aucun ordre. Ne pas brancher de producteur ni de lecteur externe sans nouvelle revue. Restent notamment la persistance du livre économique C complet, le transport privé et les [conditions de campagne](../../models/paper-stop-campaign.md). L’[écart numérique](paper-abc-endurance-2026-12-20.md) reste ouvert.

## Reproduction locale sans publication

Depuis la racine, Node 22, dépendances du dépôt installées :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-cloud paper-stop-continuity
(
  cd apps/agent/test/stop-cloud
  mkdir -p node_modules
  test -d node_modules/wrangler || ln -s ../../../node_modules/wrangler node_modules/wrangler
  ../../../../node_modules/.bin/cf deploy --dry-run --no-provision
)
node apps/agent/test/stop-cloud/workerd-relay.mjs
```
