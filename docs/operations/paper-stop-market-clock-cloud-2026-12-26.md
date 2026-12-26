# P2.1x — Surveillance du stop avec journal hors du conteneur

26 décembre 2026 · [Modèle](../../models/paper-stop-market-clock-cloud.md) · [Revue](../../models/paper-stop-market-clock-cloud.review.md) · [Mesures](evidence-paper-stop-market-clock-cloud-2026-12-26.json)

**120 créneaux sur 120 et une vente confirmée 12,200 s avant la livraison de C14.** Le rejeu après destruction du conteneur retrouve le même portefeuille, sans seconde vente ni réouverture. Verdict du banc local : `PASS/MATCH`. Le délai de départ maximal est passé de 28 ms sur le témoin P2.1w à **348 ms sur 500 ms autorisées**. Les deux environnements diffèrent : ce delta ne mesure pas à lui seul le coût du stockage.

## Mesures de l’unique essai Linux (V3)

Durée totale : **12 min 08 s** sur les 20 min autorisées, préparation et rejeu après arrêt compris. Les 119 intervalles entre départs vont de 4,695 à 5,312 s, médiane 4,999 s, soit 594,977 s du premier au dernier départ. C12 et C13 ont servi 60 créneaux chacune. Le retard médian au départ est de 38,5 ms ; le maximum à réception est de 348 ms. Écart maximal du temps monotone au temps civil écoulé : 15 ms.

| Mesure | C13 | C14 |
|---|---:|---:|
| Lancement après D | 60,042 s | 60,039 s |
| Retard du départ du carnet à D+60 s | 97 ms | 68 ms |
| Prise en charge par le processus | 597 ms | 455 ms |
| Attente avant calcul | 0 ms | 12 007 ms |
| Calcul natif | 13 316 ms | 9 740 ms |
| Livraison après D | 73,966 s | 82,245 s |
| Publication décidée / confirmée après D | 74,096 / 74,166 s | 82,353 / 82,396 s |
| Marge avant expiration | 35,834 s | 27,604 s |
| Lectures de l’ancienne révision depuis D | 15 | 15 |
| Lectures entre lancement et livraison / dans l’intervalle du calcul natif | 3 / 2 | 3 / 0 |

Deux lectures ont eu lieu entre le début et la fin du calcul natif de C13, sans preuve de simultanéité CPU. Le déclenchement sous C13 à **T+670,019 s** est intervenu pendant l’attente imposée à C14, avant son calcul, 755 ms après l’ancienne publication fixe de [P2.1v](paper-stop-market-relay-2026-12-26.md). La confirmation à T+670,045 s a pris 26 ms depuis réception, dont 14 ms d’aller-retour pour l’accusé. C14 a conservé la nouvelle bougie mais pas la position déjà vendue. Le seul champ différent du livre final injecté est l’heure de la vente.

**Point de vigilance.** L’accusé du préfixe a pris 117 ms avant l’origine. Pour les 248 événements économiques, la médiane des accusés est de 13 ms, le 95ᵉ percentile de 41 ms (rang 236) et le maximum de 330 ms. Ce maximum correspond à la réservation du créneau T+415 s : confirmation à +342 ms, départ à +348 ms. Il restait **152 ms** avant refus. Il ne faut ni extrapoler cette marge à Cloudflare distant, ni en déduire qu’une cadence 24 h/24 est acquise.

## Ce que mesure le banc

[P2.1w](paper-stop-market-clock-2026-12-26.md) surveillait une position synthétique sans aller-retour vers un stockage externe au processus. Ici, **avant chaque lecture**, Node attend que le Durable Object SQLite ait enregistré et relu la réservation. Après la lecture, le même protocole protège le règlement. L’accusé ouvre la requête suivante. Sa perte arrête la progression sans renvoi, même si la vente a déjà été écrite. Une reprise automatique n’est pas testée ni autorisée.

Le [serveur](../../apps/agent/test/stop-container/clock-cloud-server.mjs) fonctionne sous Linux amd64 émulé, Node 22.23.3, utilisateur `node`, racine en lecture seule et réseau `none`. Le [pilote local](../../apps/agent/test/stop-container/clock-cloud-workerd.mjs) utilise Miniflare 5.20261217.1 et workerd 1.20261217.1. Une liaison privée et un client HTTP dans le conteneur remplacent le transport Cloudflare distant. Aucun port publié, appel Hyperliquid, ordre réel, déploiement ou modification des anciens bancs.

T est la clôture fictive de C12. Après confirmation du préfixe 1→12 neuf, l’origine monotone vaut T+73,205 s. Les 120 créneaux vont de T+75 à T+670 s. D désigne la clôture de C13 ou C14 (T+300 ou T+600 s). À D+60 s, le lancement du calcul et la lecture du carnet doivent tenir dans les mêmes 500 ms, accusés compris. Réception sous 2 s ; publication confirmée strictement avant D+110 s. La grille ne se décale pas. La latence d’un carnet de marché réel n’est pas simulée en mode chronométré.

## Vérification

- **V1 — 13 tests du modèle et de l’acteur.** [Transitions](../../models/paper-stop-market-clock-cloud.test.ts) : `isolates injected sessions`, `refuses duplicate admission`, `checks the complete frame envelope`, `never exposes an ACK`, `retains the single pending sale`, `requires all 249 acknowledgments`, `replays the clock to reject a late 501ms wake`, `only confirms MATCH after destruction` et `isolates late effects`. [Acteur](../../models/paper-stop-market-clock-cloud.machine.test.ts) : `matches the pure reducer through 249 durable ACKs`.
- **V2 — synchronisation.** [Stockage](../../apps/agent/test/stop-container/clock-cloud-store.test.mjs) : `splits the prefix`, `prevents acknowledgement when corrupted at sync`, `rolls back the full frame and sale`, `preserves the unacknowledged committed sale` et `allows cold recovery to revoke an unconfirmed frame`. [Horloge](../../apps/agent/test/stop-container/clock-cloud-ack.test.mjs) : `counts the 500 ms ACK` autorise une lecture, `501 ms` aucune ; `lost ACK blocks the effect` et `preserves IPC receipt` vérifient l’arrêt et l’horodatage indépendant du résultat.
- **V2 — transport et arrêt.** [Serveur](../../apps/agent/test/stop-container/clock-cloud-server.test.mjs) : `one admission`, `invalid … ACK`, `interrupted response`, `missing ACK is terminal`. [Transport](../../apps/agent/test/stop-container/clock-cloud-transport.test.mjs) : `sync precedes ACK`, `absolute timeout destroys a process`, `private adapter denies other hosts` et `never retries or reports a match`. [CLI](../../apps/agent/test/stop-container/clock-cloud-bench.test.mjs) : `refuses arbitrary modes`. [Image](../../apps/agent/test/stop-container/clock-cloud-context.test.mjs) : `isolated image runs native prefix`. [Rejeu](../../apps/agent/test/stop-container/clock-cloud-replay.test.mjs) : `reconstructs private evidence` et `rejects … before creating any file`.
- **V2 — passage complet en temps injecté.** Le stockage workerd et les échanges sont réels, mais le temps virtuel attribue 0 ms aux accusés. 120 lectures (59 sous C12, 61 sous C13), 249 accusés, deux publications, une vente, `PASS/MATCH`. La chronologie et le livre final sont identiques à ceux du témoin injecté P2.1w. Les identités de démarrage et les empreintes de transport ne sont pas réutilisées.

- **V3 — `WALL`, arrêt et contrôle indépendant.** 250 réponses aux POST du scénario : un préfixe, 248 événements et le scellement. Le [journal](../../apps/agent/test/stop-container/clock-cloud-store.mjs) a conservé 249 paires `FRAME` / `SYNCED` et quatre transitions de contrôle. Après suppression du conteneur, les deux exports, avant et après redémarrage de workerd, sont identiques. Le [rejeu](../../apps/agent/test/stop-container/clock-cloud-replay.mjs) a reconstruit les six fichiers privés à partir de cet export, puis recalculé les étapes 1→14. Le premier rejeu sur l’hôte utilisait Node 22.23.1 ; un second contrôle sous 22.23.3 donne le même rapport hors champ `node`. Le conteneur a bien exécuté Node 22.23.3.
- **V3 — audit hors ligne.** Un contrôle Python indépendant a refait la chronologie, les 250 empreintes de transport et les 502 empreintes d’état sur une copie de SQLite avec son journal WAL. Il retrouve une seule vente (trame 246), deux niveaux acheteurs et une commission de 6 points de base, recalculés en décimal à 10⁻⁹ USD près. Vérification d’intégrité SQLite réussie. Les empreintes des 13 fichiers privés contrôlés n’ont pas changé. Aucun conteneur du banc ne subsiste.

**Non-régression.** 99 tests ciblés côté agent (59 nouveaux, 40 P2.1w). Au total : 1 706 tests modèles, 1 630 agent (27 ignorés), 316 backtest ; `pnpm check` et `pnpm test --concurrency=1` : 20/20 tâches chacun. La suite tournait en parallèle à priorité réduite pendant une partie de la mesure. `pnpm lint` réussi avec deux avertissements préexistants. Biome valide les 28 fichiers de code et tests dédiés ou modifiés hors `models/index.ts`. Sur ce fichier d’exports, le lint passe mais le format et le tri globaux échouaient déjà avant les trois nouveaux exports ; pas de réécriture sans rapport avec le banc.

## Avant un passage distant

La plus grande réponse du serveur faisait 1 192 453 octets, sous la borne de 2 Mio. L’export complet, lu ici par RPC local et non par le canal des trames, faisait **2 109 293 octets**, soit 12 141 de plus que cette borne. Prévoir une lecture privée par morceaux et vérifier l’intégrité après assemblage. Une revue distincte devra aussi borner la durée, le coût des 250 échanges et des synchronisations, l’arrêt de secours et le retour en veille. Aucun service distant n’a été activé.

## Reproduction sans essai chronométré

Depuis la racine, avec Node 22, les dépendances installées et les paquets construits :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-clock-cloud
pnpm --filter @dodash/agent exec vitest run test/stop-container/clock-cloud- paper-stop-market-clock
umask 077
d=$(mktemp -d)
node apps/agent/test/stop-container/clock-cloud-bench.mjs --injected "$d/test" > "$d/mesures.json"
```

Le dossier cible doit être neuf. Conserver les fichiers privés hors Git. Le JSON publié ne contient ni le journal brut ni les portefeuilles et ne suffit pas à les reconstruire. Le passage Linux est à usage unique ; une nouvelle mesure ou un déploiement nécessiteraient une nouvelle décision.
