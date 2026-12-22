# P2.1g — Préparation de la collecte autonome, 22 décembre 2026

**Le banc local a enregistré 2 600 tentatives simulées sans doublon.** Les 2 599 réponses utilisables et l’unique trou SOL injecté ont été rapprochés avec le plan. Aucune requête publique, aucune collecte programmée et aucun changement sur Cloudflare. Le contrôle par un autre processus du même ordinateur ne remplace pas une veille sur une machine indépendante.

[Protocole](../../models/paper-stop-autonomy.md) · [Revue](../../models/paper-stop-autonomy.review.md) · [Résultats et incidents](evidence-paper-stop-autonomy-2026-12-22.json) · [Témoin P2.1f](paper-stop-handoff-2026-12-22.md)

## Déroulement

Le banc vérifie d’abord l’empreinte du rapport P2.1f et la chaîne SQLite de C. Il reprend uniquement les identités de créneau, produit, révision et partage. Il ajoute les demandes de bougies et varie les heures de départ et de réponse sur une horloge virtuelle. Chaque réservation est validée dans SQLite avant l’invocation du transport fictif. La reprise après les quatre premières demandes et celle après huit demandes dans un processus neuf donnent la même tête finale.

| Mesure | Résultat simulé |
|---|---:|
| Clôtures / demandes de bougies / lignes prévues | 288 / 1 152 / 3 100 |
| Carnets demandés / dont partagés avec FAST_15 | 1 448 / 722 |
| Retard au départ | 5 à 450 ms |
| Délai de réponse après envoi, carnets valides | 25 à 1 224 ms |
| Délai de réponse après envoi, bougies | 250 à 2 742 ms |
| Pic en vol toutes familles | 6 |
| Pics sur 60 s glissantes, bougies / carnets | 4 / 17 |
| Tentatives non résolues en fin de journée | 0 |

Ces délais sont injectés, pas mesurés sur Hyperliquid. Le plafond interne de 4 demandes de bougies et 48 de carnets sur 60 s n’est pas une preuve du budget pondéré d’une IP partagée. Les observations proviennent d’un plan connu : aucun nouveau résultat financier ne peut être attribué à ces latences.

## Contrôles

- **V1 — modèle.** `paper-stop-autonomy.test.ts`, `.machine.test.ts`, `paper-stop-autonomy-plan.test.ts` : parité avec XState, identités uniques, limite glissante, horloge, collisions, départ tardif, partage, fin et veto. Les 722 lectures lentes ne sont pas ajoutées au total.
- **V2 — incidents séparés.** `paper-stop-autonomy-storage.test.mjs`, `paper-stop-autonomy.test.mjs` et `paper-stop-autonomy-watch.test.ts` : échec transactionnel avant envoi, reprise, refus d’écrasement et d’altération, délais et preuve indisponible. Dans `paper-stop-autonomy-probes.mjs`, un second processus constate `STALE` à +2 001 ms sur une lecture figée sans modifier le fichier. STOP durable, puis réponse tardive refusée par conflit. Une réouverture avec réservation incertaine conduit à `LOST`, sans répétition. Dans ces deux cas la tentative reste comptée et non résolue. Un 429 simulé arrête la session ; une réponse L2 trop tardive est comptée comme manquante. Les quatre incidents sont isolés du témoin nominal.
- **V3 — contrôle indépendant.** Relecture Python/SQLite des 5 202 événements (ouverture, 2 600 réservations, 2 600 résultats, fin) : vérification de chaque identité de bougie et de carnet, des horloges, des fenêtres glissantes, de la concurrence, des compteurs et des empreintes successives. Tête `c1fc734697a2aef531ede38ef1a40c26cf64e7937471cfdbe1ef83ff29ac6ba1`. Le fichier source P2.1e est inchangé ; deux exécutions des sondes donnent un rapport identique, SHA-256 `b324277d270890cf716c8e27e91d161821892127c64c6ee74731572f26a0d595`.

## Reproduction hors ligne

Node 22.23.3, dépendances installées. Reprendre le répertoire temporaire `$d` et le `day.sqlite` de la [journée synthétique](paper-stop-day-2026-12-22.md#reproduction-hors-ligne), depuis la racine :

```sh
pnpm --filter @dodash/models build
cli=apps/agent/scripts/paper-stop-autonomy.mjs
node "$cli" simulate "$d/day.sqlite" "$d/transport.sqlite" > "$d/result.json"
node "$cli" report "$d/day.sqlite" "$d/transport.sqlite" > "$d/read.json"
cmp "$d/result.json" "$d/read.json"
node "$cli" inspect "$d/day.sqlite" "$d/transport.sqlite" 1801440091000
node apps/agent/scripts/paper-stop-autonomy-probes.mjs "$d/day.sqlite" > "$d/probes.json"
cmp "$d/probes.json" docs/analysis/evidence-paper-stop-autonomy-2026-12-22.json
```

`simulate` exige une destination neuve. `resume` reprend seulement entre tentatives résolues ; `stop` agit uniquement sur ce journal local. Tous deux prennent les mêmes deux chemins. `inspect` prend en plus une date virtuelle UTC en millisecondes et sort avec le code 2 en cas de retard, arrêt, échec ou preuve indisponible. `report` exige la fin du scénario nominal.

## Avant toute collecte réelle

Le banc ne lance ni service ni requête. En particulier, **34 des 1 448 départs L2 précèdent même la première réponse de bougies de leur révision** (rapprochement des `RESERVE` L2 avec le minimum des `RESULT` bougies par révision). Ce sont les créneaux transférés sous l’hypothèse P2.1f d’une publication à clôture +60 001 ms. Dans ce banc de transport, cette révision est une étiquette héritée du témoin, pas une protection disponible à l’envoi. Il faut relier les publications à la réception des bougies et au calcul effectif de C, sans supposer la protection déjà disponible. Puis vérifier sur cible la réservation au départ réel, le manifeste et la parité, le budget IP, une veille indépendante et un arrêt durable. L’autorisation humaine reste distincte. La journée du 31 janvier 2027 n’est pas armée.
