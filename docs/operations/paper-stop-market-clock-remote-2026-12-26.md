# P2.1y — Surveillance privée des stops sur Cloudflare

26 décembre 2026 · [Modèle](../../models/paper-stop-market-clock-remote.md) · [Revue](../../models/paper-stop-market-clock-remote.review.md) · [Témoin Linux local](paper-stop-market-clock-cloud-2026-12-26.md)

**Essai expiré (`EXPIRED`), audit `UNVERIFIED`.** Les deux exports contiennent les 120 lectures et une vente simulée sur deux niveaux. Le rejeu indépendant retrouve exactement le portefeuille de C14. Les [lectures différées](#relecture-différée-à-1504-utc) confirment l’arrêt sur expiration, pas la dernière vérification distante ni la clôture nominale. Aucun lancement, aucun second essai. [Mesures expurgées](evidence-paper-stop-market-clock-remote-2026-12-26.json).

## Portée de la mesure

Un seul déclenchement le 26 décembre à 13:49 UTC. Données synthétiques, aucune connexion à Hyperliquid. M désigne la minute UTC du Cron. T désigne la clôture fictive de C12 ; le temps de marché reprend à T+73,205 s après le calcul du préfixe. Les lectures sont attendues toutes les 5 s de T+75 à T+670 s. Le calcul de C14 inclut volontairement une attente de 12 s. Ne pas confondre une lecture pendant cette attente avec une lecture pendant le calcul natif.

L’[objet SQLite](../../apps/agent/test/stop-container/clock-remote-worker.mjs) réserve le démarrage avant tout effet. Le [port privé](../../apps/agent/test/stop-container/clock-remote-port.mjs) n’autorise qu’un démarrage, 30 contrôles de santé au plus, un POST initial et 249 suivants sans renvoi. Chaque réservation est relue après synchronisation avant d’autoriser le départ. Une vente, même déjà écrite, ne rend pas la séquence valide si une confirmation manque. La perte de RPC déclenche un veto distinct du journal économique. `RECORDED` ne vaut pas `MATCH`.

## Déploiement et limites

Version dormante 17, version d’essai 18 déployée à 100 %, aucune URL, aperçu ou SSH. Image épinglée, Node 22.23.3 Linux amd64 non privilégié, Internet désactivé. L’outil a terminé le déploiement 22 min 15,183 s avant M ; la mise à jour de l’application conteneur est horodatée 21 min 48,197 s avant M. Les deux délais dépassent les 20 min requises. Six objets antérieurs inactifs, exports privés intègres avant changement. Démarrage refusé à M+60 s ; inactivité bornée à 270 s, arrêt interne de Node à 775 s puis arrêt forcé après 2 s. Alarme de secours à M+810 s ; délai de RPC à M+825 s, veto de secours sous 12 s. Retour en veille préparé avant l’armement, déclenché par le résultat ou indépendamment au plus tard à M+840 s.

**Budget vérifié avant publication.** Forfait Workers Paid en USD, capacité disponible pour une `standard-2` (1 vCPU, 6 Gio, 12 Go), pas de changement de forfait. Le [Cron](https://developers.cloudflare.com/workers/platform/limits/) autorise 15 min de temps écoulé ; 280 requêtes séquentielles au maximum contre 10 000 sous-requêtes par défaut. [Objet SQLite](https://developers.cloudflare.com/durable-objects/platform/limits/) : 30 s de CPU actif par invocation par défaut, pas 30 s d’attente réseau. La réussite du contrôle local ne garantit pas la latence ni le temps CPU distant.

Aux [tarifs conteneur](https://developers.cloudflare.com/containers/pricing/) consultés le 26 décembre, 840 s à plein CPU coûtent `840 × (0,000020 + 6 × 0,0000025 + 12 × 0,00000007)` = **0,030106 USD** avant franchises. Pour [l’objet durable](https://developers.cloudflare.com/durable-objects/platform/pricing/), 840 s à 128 Mio correspondent à 105 Go·s, soit **0,001313 USD** hors franchise. Hors trafic, logs, Worker, stockage et requêtes. Le nominal de 502 transitions inclut 502 écritures de journal et 502 de tête, plus fragments, vente et contrôles ; les index, relectures et opérations de la plateforme ne se déduisent pas de ce seul total. Il s’agit d’estimations, pas d’une facture.

## V3 — Résultat distant

### Temps réel du service

Le Cron a signalé `ADMIT` à M+53,945 s. Réservation à +54,301 s, démarrage demandé à +54,396 s, instance en marche à +55,013 s, `READY` à +56,148 s. L’échéance est calculée depuis **M** : il restait 753,852 s à `READY`. L’alarme a signalé `EXPIRED` à 14:02:30,664 UTC, le Cron à 14:02:31,149. Les traces (CPU / temps écoulé en ms) indiquent 2 / 757 187 pour le Cron, 1 201 / 756 912 pour la RPC et 470 / 1 151 pour l’alarme. Les durées se recouvrent ; un transport `ok` ne qualifie pas le calcul. Entre les statuts en marche et inactif, 755,987 s correspondent à environ **0,0271 USD** à plein CPU pour le conteneur seul, sans mesure de consommation réelle.

### Temps de marché synthétique

120 réservations et 120 lectures sur la grille attendue. Retard au départ : minimum 95 ms, médiane 103 ms, p95 117 ms, maximum 263 ms. Réception à +263 ms au pire. Intervalles entre départs : 4,838 à 5,154 s, médiane 5 s. D est la clôture du calcul concerné. Les heures de `RESULT` et `PUBLISH` sont celles des **événements**, pas de la livraison IPC ni de la confirmation de publication.

| Calcul | Lectures sur le parent (dont depuis D) | Retard du carnet à D+60 s | `RESULT` après D | `PUBLISH` après D |
|---|---:|---:|---:|---:|
| C13 | 59 (14) | 251 ms | 67,047 s | 67,283 s |
| C14 | 61 (15) | 263 ms | 78,161 s | 78,438 s |

Vente SOL fictive unique à la trame 246 : réception à T+670,096 s, événement à T+670,098 s. La réception précède l’événement `RESULT` de C14 de 8,065 s. Le calcul décimal indépendant retrouve 5,18376607 SOL vendus à un prix moyen de 164,19290994 USD sur deux niveaux et 0,51068258 USD de frais (6 pb, une seule fois). C14 écarte les effets économiques concurrents sans rouvrir la position.

### Ce qui manque pour conclure

Les deux fichiers SQLite sont identiques (1 957 888 octets chacun), intègres, avec 2 157 503 octets utiles sur 14 pages, maximum 483 892. Contrôle indépendant des 507 fragments et des **498 transitions sur 502** : réservation, démarrage, 248 trames et 248 synchronisations. Le préfixe et les 247 événements vont jusqu’à `PUBLISH` de C14. Une synchronisation ne prouve pas la réception d’un accusé par Node. Aucun `VERIFIED`, `SEAL` ou `STOPPED` dans les données exportées, pas de trace des 249 accusés. Le [rejeu neuf](../../apps/agent/scripts/paper-stop-market-relay-engine.mjs) de C1 à C14 retrouve la même empreinte du portefeuille en s’arrêtant au dernier événement disponible, sans créer de fin fictive. La commande d’audit ci-dessous refuse ces fichiers (`UNVERIFIED`).

Le [chemin de vérification](../../apps/agent/scripts/paper-stop-market-clock-runner.mjs#L263-L267) recalcule tout le scénario après la dernière publication et avant `VERIFIED`. Les données ne permettent pas d’attribuer l’expiration à une opération précise. Pour [l’intégration autonome](../../models/paper-stop-autonomous.md), séparer le calcul de surveillance et le rejeu indépendant, sans retirer le contrôle final ni allonger les échéances.

### Retour en veille

Instance inactive à 14:02:31 UTC. Worker dormant v19 créé à 14:02:42,373, déployé à 100 % sans cible, URL ni aperçu. L’image n’était pas encore rétablie au premier contrôle ; configuration initiale confirmée après propagation (mise à jour à 14:03:31,437). Sept instances inactives, six exports historiques inchangés octet pour octet et 41 autres Workers inchangés.

**Limite de la preuve d’arrêt :** malgré les traces d’expiration, les deux exports s’arrêtent à `READY` dans le journal de contrôle, avec table de veto vide et métadonnée correspondant à M+810 s. Ni le terminal durable ni l’effacement de l’alarme ne sont donc attestés. Ce constat ne démontre pas non plus qu’une alarme reste active. Aucun réarmement ni effacement des objets.

### Relecture différée à 15:04 UTC

Deux nouveaux téléchargements en lecture seule du même objet, à 15:03:57 et 15:04:28 UTC, sans redémarrage, donnent des fichiers identiques et intègres de 1 957 888 octets. Leur empreinte diffère de la première paire. La tête, les 498 transitions, les 507 fragments et la vente restent identiques ligne à ligne. Le journal de contrôle contient désormais `TICK → READY → FAIL/EXPIRED`, le veto `EXPIRED` est daté de M+810,000 s et la valeur de la clé 1 de `_cf_METADATA` est passée de l’échéance à `NULL`. Le [lecteur de contrôle](../../apps/agent/test/stop-container/clock-remote-control.mjs) confirme `failed` et le [lecteur de preuve](../../apps/agent/test/stop-container/clock-remote-export.mjs) rejette les deux fichiers avec veto. La version dormante 19 reçoit toujours 100 % du trafic configuré, sans URL ; la configuration du conteneur correspond à celle d’avant l’essai et les sept instances sont inactives.

**Conclusion : l’arrêt sur échec est confirmé.** Le délai exact de visibilité de ces écritures est inconnu. Le premier constat reste conservé dans `exports` et `shutdown`, le complément dans `delayedReadOnlyCheck`. Aucun `VERIFIED`, `SEAL` ou `STOPPED` nominal n’est apparu : l’audit reste `UNVERIFIED`.

## Vérification hors ligne

- **V1 — 15 tests** du [réducteur](../../models/paper-stop-market-clock-remote.test.ts) et de [l’acteur](../../models/paper-stop-market-clock-remote.machine.test.ts) : `admits only M`, `pins outer object`, `ignores a duplicate tick`, `uses exclusive work and closure deadlines`, `preserves veto and seal`, `separates RECORDED` et `matches the pure reducer`.
- **V2 — lancement et arrêt.** [Configuration](../../apps/agent/test/stop-container/clock-remote-config.test.mjs) : `pins one private instance`, `restores a triggerless private Worker`, `keeps earlier modes separate`. [Image](../../apps/agent/test/stop-container/clock-remote-context.test.mjs) : `adds a process-level cutoff`. [Port](../../apps/agent/test/stop-container/clock-remote-port.test.mjs) : `exactly 250 distinct POSTs`, `health retries stop at attempt 30`. [Worker](../../apps/agent/test/stop-container/clock-remote-worker.test.mjs) : `denies both HTTP entry points`, pertes avant et après vente, `losing a completed RPC`, `closes on an alarm`, `vetoes a hung RPC`, `stops work when SEALED synchronization itself crosses the work deadline`.
- **V2 — récupération.** [Export](../../apps/agent/test/stop-container/clock-remote-export.test.mjs) : `reconstructs the full >2 MiB journal twice`, fragments manquants, ajoutés, permutés, surdimensionnés, mélange de sessions, tête modifiée et veto. [Reconstruction](../../apps/agent/test/stop-container/clock-remote-bench.test.mjs) : `refuses a repeated file` et `both snapshots must match the independent release identity`. Le contrôle workerd local avec les réponses Linux P2.1x injectées retrouve 502 transitions et une alarme vide. Rejeu local : 120 créneaux, 2 221 546 octets utiles sur 18 pages, maximum 483 892 octets. Ce témoin n’est pas une preuve distante.

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-clock-remote
pnpm --filter @dodash/agent exec vitest run test/stop-container/clock-remote
```

Le plan de contrôle télécharge chaque base SQLite entière, sans réveiller l’objet. La pagination est appliquée **à la lecture SQL locale**, pas au téléchargement du fichier. Garder hors dépôt les deux téléchargements indépendants et `target.json` (champs `at` en ms UTC, `version` et `image` au format `sha256:…` tirés du déploiement), fichiers en mode 0600. Aucun point d’entrée public pour l’export.

```sh
umask 077
node apps/agent/test/stop-container/clock-remote-bench.mjs \
  "$private/target.json" "$private/1.sqlite" "$private/2.sqlite" "$private/new"
```

Cette commande hors réseau refuse un dossier de sortie existant. Le rejeu `PASS` laisse le verdict `UNVERIFIED` jusqu’au contrôle indépendant de la vente, des horloges et du retour en veille. Ne jamais utiliser un export local ou une copie du premier téléchargement comme deuxième preuve.
