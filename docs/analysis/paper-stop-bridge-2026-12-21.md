# P2.0t — Suivi passif des positions C en répétition locale

**Les 21 allers-retours sont réconciliés. Aucun ne permet de départager 5 et 15 secondes.** Le [journal de répétition](../operations/paper-abc-experiment-2026-12-20.md) contient les règlements et les protections, mais pas l'heure effective de publication ni les carnets correspondants. Dans le [rapport JSON](evidence-paper-stop-bridge-2026-12-21.json), `NO_PUBLICATION_TIMES`, `complete: false` et `netDelta: null` signifient « non mesuré », pas « gain nul ». Les carnets de décembre n'ont pas été réutilisés.

## Vérification du journal (V3)

Semaine **synthétique** du 23 au 29 janvier 2027 UTC, 2 016 révisions × 4 produits = 8 064 lignes C. Aucun accès au pilote. Les chiffres servent à vérifier la comptabilité, pas à estimer la rentabilité d'une stratégie.

| Produit | Ouvertures et clôtures | Modifications du stop | Net simulé après frais (USD) |
|---|---:|---:|---:|
| BTC | 0 | 0 | 0,00 |
| ETH | 7 | 8 | +28,64 |
| SOL | 7 | 0 | −104,56 |
| XRP | 7 | 8 | +28,64 |
| Total | 21 | 16 | −47,28 |

Toutes les entrées sont LONG. Aucune position résiduelle ; l'ordre encore en attente ne compte pas comme une ouverture. Vérification indépendante des règlements et des 37 événements de protection ; net de −47,279389699 USD conforme au bilan C du jour 7 à 10⁻⁸ USD près. Empreinte SHA-256 de la base testée avant et après lecture : `4da7f54c7ba7d4622eaf2908d2001bb653dcf64d136c1c581f0bc262d51398d1`. Une copie altérée a été refusée (`INVALID_HISTORY`, code 1). Aucune base n'est publiée.

## Flux horodaté et contrôles

- **V1** — [Modèle](../../models/paper-stop-bridge.md) et [tests unitaires](../../models/paper-stop-bridge.test.ts) : identité, révisions contiguës, LONG et SHORT, entrée brute et prix moyen frais inclus, stop non desserré, clôture intégrale, premier contact et calcul net.
- **V2** — [Tests intégrés](../../apps/agent/scripts/paper-stop-bridge.test.mjs) : parité acteur/résolveur, deux cadences sur les mêmes trames synthétiques, trous, profondeur insuffisante, arrêt et réponse tardive. V3 couvre aussi les bases absentes ou étrangères.
- **Utilisation** — Dans l'[adaptateur](../../apps/agent/scripts/paper-stop-bridge.mjs), créer un `createPaperStopFeed(productId)` par produit. Fournir à `observeRevision(event, read)` les publications C validées depuis la première révision. Le lecteur injecté attend le créneau demandé (`productId`, `slotAt`, `signal`) et renvoie `{raw, sentAt, receivedAt}` ou une absence. Une nouvelle publication annule la lecture précédente. Appeler `stop()` à la fin. Aucun minuteur ni transport lancé par défaut.

Chaque cadence conserve son premier contact, même sans profondeur suffisante. Si la quantité est intégralement couverte, le modèle compare le prix moyen disponible au règlement paper de sortie, en remplaçant les frais de sortie par 6 pb du notionnel estimé. Ce n'est ni une exécution garantie ni un rejeu dynamique. Le motif exact de sortie n'est pas déduit du prix.

## Reproduction locale

Depuis la racine (Node 22.23.3, dépendances du dépôt installées) :

```sh
set -e
d=$(mktemp -d)
pnpm --filter @dodash/models build
node apps/agent/scripts/abc-experiment.mjs simulate "$d/week.sqlite" > "$d/sim.json"
node apps/agent/scripts/abc-experiment.mjs report "$d/week.sqlite" 7 > "$d/day7.json"
shasum -a 256 "$d/week.sqlite" > "$d/before"
node apps/agent/scripts/paper-stop-bridge.mjs report "$d/week.sqlite" > "$d/stops.json"
shasum -a 256 -c "$d/before"
cmp "$d/stops.json" docs/analysis/evidence-paper-stop-bridge-2026-12-21.json
```

Étape suivante proposée : définir avant collecte une observation simultanée des publications et des carnets, avec couverture et interruptions rapportées séparément. Aucun collecteur continu, ordre, déploiement ou changement de C dans cette étape.
