# P2.1o — Du stop SOL à la reprise de C sur Cloudflare

25 décembre 2026 · [Modèle](../../models/paper-stop-reconcile-cloud.md) · [Revue](../../models/paper-stop-reconcile-cloud.review.md) · [Témoins comptables locaux](evidence-paper-stop-reconcile-2026-12-25.json)

**V3 — MATCH.** [Preuves et chronologie](evidence-paper-stop-reconcile-cloud-2026-12-25.json). Un seul créneau, à 22:33 UTC, avec 22 min 39 s de propagation. Trois processus distincts. Les deux alarmes ont conduit aux réservations 225 et 195 ms après leurs échéances respectives. Ces écarts incluent la relecture préalable.

| Mesure | Résultat |
|---|---:|
| Douze premiers pas du moteur | 59,083 s |
| Calcul du pas 13 | 4,893 s |
| Synchronisation de la sortie après le départ HTTP | 259 ms |
| Avance sur les en-têtes HTTP | 4 850 ms |
| Prix de sortie pour 5,183766 SOL | 165 USD |
| Frais de sortie / frais cumulés | 0,513193 / 0,599251 USD |
| Résultat réalisé / solde SOL | −5,864014 / 9 994,135986 USD |
| Équité des quatre poches après reprise | 39 994,135986 USD |

Deux exports SQLite indépendants identiques, intégrité vérifiée. Le rejeu des neuf transitions du banc et des six transitions de reprise, puis des deux projections et des deux journaux comptables, retrouve les états persistés. Les instantanés initiaux et les projections correspondent à [P2.1m](paper-stop-interlock-cloud-2026-12-25.md). Les quatre lignes comptables et l’unique écriture de vente anticipée sont identiques à P2.1n. Recalcul indépendant en décimal à moins de 10⁻⁹ USD. À 14, SOL reste à plat et les limites ETH et XRP sont en attente, non exécutées.

**Fermeture vérifiée.** Image précédente rétablie, aucune cible Cron, seule liaison `PROBE`, aucune URL, six instances répertoriées inactives. Les cinq objets antérieurs ont conservé leurs octets et les 41 autres Workers leurs dates de modification. Aucun nouvel essai programmé.

## Méthode

Objet privé neuf `P2.1o-v1`. La première exécution de Node calcule le livre 12. Après destruction, une alarme à +120 s réveille le deuxième processus pour le calcul 13. Pendant cette requête, le Durable Object injecte deux carnets synthétiques et synchronise la projection des stops. Le chevauchement est mesuré jusqu’aux en-têtes HTTP, pas jusqu’à la fin du calcul CPU.

Après réception et validation du témoin 13, le contrôleur relit la sortie SQLite. Seul le processus qui vient de calculer 13 accepte une requête de règlement. Le courtier paper utilise les fonds de 12, la sortie observée et le contexte de 13. Le témoin sans franchissement conserve son règlement d’origine. Les deux livres sont enregistrés séparément dans une transaction. Une seconde alarme à +120 s après arrêt déclenche la reprise des deux livres sur une nouvelle bougie plate, sans recalcul des treize premières.

## Vérification locale

- V1 — `models/paper-stop-reconcile-cloud{,.machine}.test.ts` : ordre des transitions, bornes temporelles, trois identités de processus, rejet des doublons et arrêt terminal.
- V2 — `apps/agent/test/stop-container/reconcile-{server,cloud,worker}.test.mjs` et `context.test.mjs` : refus du règlement anticipé, du rejeu et d’une sortie disparue pendant la synchronisation, rollback, altération des livres ou de l’écriture, perte d’accusé et réveils invalides. Trois processus Docker Linux amd64 isolés du réseau ont reproduit les instantanés natifs. Sous workerd local, les deux alarmes réelles ont abouti à `MATCH` avec les réponses Linux injectées.

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-reconcile-cloud
pnpm --filter @dodash/agent exec vitest run test/stop-container
d=$(mktemp -d)
node apps/agent/test/stop-container/context.mjs "$d/image" --reconcile
docker build --platform linux/amd64 --network none --provenance=false -t dodash-stop-local:reconcile "$d/image"
```

La reproduction locale n’arme aucun service. Ce scénario ne valide ni une surveillance permanente, ni la liquidité réelle, ni les sorties simultanées, ni la rentabilité d’une stratégie.
