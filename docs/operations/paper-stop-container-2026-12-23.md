# P2.1j — Qualification privée du moteur C dans Cloudflare Containers

23 décembre 2026 · [Modèle](../../models/paper-stop-container.md) · [Revue](../../models/paper-stop-container.review.md) · [Preuve](evidence-paper-stop-container-2026-12-23.json)

**Parité locale confirmée, parité distante non vérifiée.** L’image a été publiée et le service privé créé. Aucun résultat distant n’a été observé pour le créneau unique. Le service a été remis en veille sans relance.

## Ce qui a été testé

La stratégie C reste sous Node 22.23.3. Le Worker ne calcule aucun indicateur. Il réserve l’essai dans un Durable Object SQLite, démarre le conteneur sans Internet et lui demande un seul calcul sur des bougies synthétiques. Le scénario reprend [le moteur de P2.1i](../analysis/paper-stop-collector-2026-12-23.md) et son test synthétique, **pas** les données publiques du 23 décembre. La révision 12 protège uniquement SOL LONG ; après une bougie supplémentaire la révision 13 est à plat. Les quatre poches, leurs historiques et les paramètres du livre participent aux empreintes.

| Cible | Démarrage économique (12 pas) | Pas incrémental | Comparaison |
|---|---:|---:|---|
| Node natif macOS arm64 | 18,808 s | 1,844 s | Référence |
| Docker Linux amd64 émulé, sans réseau | 140,969 s | 11,760 s | Deux livres identiques |
| Cloudflare Containers | Non mesuré | Non mesuré | Aucune preuve |

Les durées mesurent `compute` dans le processus Node, pas le démarrage de l’infrastructure. L’émulation locale ne prédit pas la vitesse distante. Ce contrôle ne remplace ni le [test d’endurance](paper-abc-endurance-2026-12-20.md), ni la validation de toutes les trajectoires numériques, ni le test de conservation du livre après redémarrage.

## Publication, contrôles et repli

- Service distinct `dodash-paper-stop-container`, classe `ContainerProbe`, zéro domaine, workers.dev et prévisualisations désactivés, requêtes HTTP refusées. Aucun secret de trading. Une instance `standard-2` maximum, SSH désactivé dans la configuration. La CLI `cf` 1.1.0 signale que la politique de placement par défaut est dépréciée. Elle permet ici de plafonner explicitement le nombre d’instances ; revoir le placement avant exploitation continue.
- Image non privilégiée, base Node épinglée, contexte limité à trois fichiers. Empreinte du manifeste local et publié : `sha256:aff98815be785391cb5ee7b3d12ee07015db195b0e275e3a485bd98305535c20`. Première version dormante `014ee235-b6c2-4058-bb3c-a341da3cac47`. Version temporaire `8ffd864d-e0f6-4ad2-91bf-7bd1bbd6be8e` : un seul créneau autorisé le 23 décembre à 11:57 UTC, sans retry du calcul. Le disque du conteneur ne fait pas foi.
- La publication du Cron s’est terminée vers 11:52:58 UTC, seulement quatre minutes avant le créneau. [Cloudflare indique que la propagation peut prendre jusqu’à 15 minutes et faire manquer une invocation](https://developers.cloudflare.com/workers/configuration/cron-triggers/#2-update-configuration). C’est une cause possible, pas un diagnostic certain. Le flux en direct et les recherches de télémétrie n’ont retourné aucun événement du banc. L’export du Durable Object a répondu HTTP 500 ; son espace de noms ne recensait aucun objet. Il n’existe donc aucune preuve de démarrage, ni de divergence numérique distante.
- Fermeture à 11:59 UTC : version `72873ea8-67dc-47cd-a9a0-f0fe4746b484` sans cible déployée ni variable d’admission, seule liaison `PROBE`. Vérification vers 12:00 UTC : 0 instance active ou inactive répertoriée, aucune URL ni domaine et 41 Workers antérieurs inchangés. L’image et le service privé restent disponibles. Aucun second créneau autorisé. Pour un nouvel essai, prévoir au moins 20 minutes de marge après déploiement et contrôler l’arrivée du déclencheur indépendamment du résultat moteur.
- Repli : déployer le même manifeste **sans** mode `parity`, vérifier l’absence de cible, de `PROBE_AT` et d’instance active. Ne pas restaurer la version temporaire ni réinitialiser la réservation. Aucune activation du 31 janvier, aucun service de collecte continue, aucun ordre. La facturation effective n’est pas déduite des temps de calcul.

## Reproduction locale sans publication

Depuis la racine avec Node 22.23.3, dépendances du projet et Docker :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-container
pnpm --filter @dodash/agent exec vitest run test/stop-container
s=apps/agent/test/stop-container
d=$(mktemp -d)
node "$s/probe.mjs" --once > "$d/native.json"
node "$s/context.mjs" "$d/image"
docker build --platform linux/amd64 --network none --provenance=false -t dodash-stop-local:check "$d/image"
docker run --rm --platform linux/amd64 --network none --read-only --cap-drop ALL dodash-stop-local:check --once > "$d/linux.json"
```

- **V1** — `paper-stop-container.test.ts` et `paper-stop-container.machine.test.ts` : identité du runtime, preuve et positions exactes, unique admission, perte, expiration et veto.
- **V2** — `context.test.mjs` et `worker.test.mjs` : contexte minimal, processus détaché, simulation du Worker avec SQLite, refus HTTP, réservation avant effet, échec et fermeture. Contrôle séparé de l’image Docker et comparaison stricte hors chronométrage.
- **V3** — contrôle Cloudflare, rapprochement du résultat disponible et arrêt décrits ci-dessus. La reprise du portefeuille et du journal de marché hors du [disque éphémère](https://developers.cloudflare.com/containers/faq/) reste à implémenter avant toute collecte autonome.
