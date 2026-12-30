# Connexion directe à Hyperliquid sur IP partagée — paper C

28 décembre 2026 UTC · P2.1z7 · code `6e7f448` · [Modèle](../../models/paper-stop-autonomous-shared.md) · [Revue](../../models/paper-stop-autonomous-shared.review.md) · [Architecture](paper-stop-autonomous-link-2026-12-28.md#cible-cloudflare)

**Connexion directe sur IP partagée vérifiée sur un lot : 8/8 lectures à 19:16 UTC, retour en veille v7.** Voir le [réveil anticipé](#réveil-anticipé). Le premier créneau, à 18:00 UTC, avait été refusé avant tout accès au marché : Cron à +49 s pour une limite de +45 s, puis retour en veille v5. [Mesures du premier créneau](evidence-paper-stop-autonomous-shared-2026-12-28.json).

## Décision

Le Worker peut utiliser son `fetch` standard pour les deux lectures publiques. Le [profil partagé](../../models/paper-stop-autonomous-egress.ts) accepte explicitement une disponibilité non garantie. Il ne faut ni inventer d’adresse, ni mettre à zéro le trafic tiers, ni abandonner le décompte en changeant d’IP. Les 192 unités sur 60 s glissantes sont **notre plafond commun**, soit 16 % de la [limite REST par IP](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits), pas une réservation chez Hyperliquid. Le [calcul de charge](paper-stop-autonomous-budget-2026-12-27.md) reste prudent sur l’arrondi des bougies.

La pièce `BUDGET` signée et une observation indépendante doivent concorder sur le transport, le profil, la version, la configuration, le manifeste, les dates et le coût. Seul `CLOUDFLARE_SHARED_V1` sélectionne cette politique. Le profil du collecteur à IP exclusive reste distinct : ni conversion implicite ni repli. La [vérification de la pièce](../../models/paper-stop-autonomous-network-budget.ts) n’autorise pas à elle seule une activation.

## Ce qui a été vérifié localement

| Vérification | Tests nommés et résultats |
|---|---|
| V1 — admission | [Signature](../../apps/agent/scripts/paper-stop-autonomous-release-admission.test.mjs) `only independently pinned shared egress…`, `matching shared claims cannot relax…` ; [profil](../../models/paper-stop-autonomous-network-budget.test.ts) `never infers shared from missing or fixed evidence…`. Preuve manquante, modifiée, expirée ou substituée : refus. |
| V1 — poids et réouverture | [Débits](../../models/paper-stop-autonomous-egress.test.ts) `retains unresolved debits through the latest handoff…`, `rejects incomplete, forged or hybrid profiles…` ; [intégration](../../apps/agent/test/stop-autonomous/shared-integration.test.mjs) `a shared allocation requires the weighted direct transport…`, `unordered replies, safe cold replay…`. La première série de quatre requêtes de 201 bougies reste imputée pour 96 unités, même après changement de propriétaire. |
| V2 — arrêt du DAY | [Intégration](../../apps/agent/test/stop-autonomous/shared-integration.test.mjs) `V2 shared DAY: %s preserves proven economics…` : à C13, premier 429 → `RATE_LIMIT`, lectures annulées, cinquième requête bloquée, débits conservés, veto persistant et alerte `STOPPED`. Si la vente simulée SOL est déjà établie, elle reste enregistrée. Sinon un carnet âgé de 2 001 ms laisse la position ouverte sous `UNCERTAIN`. Aucun redémarrage après réouverture. |
| V2 — sonde | [Réducteur](../../models/paper-stop-autonomous-shared.test.ts) `accepts both receipt deadlines…`, `keeps failures stable…` ; [acteur](../../models/paper-stop-autonomous-shared.machine.test.ts) `matches the reducer…` ; [Worker](../../apps/agent/test/stop-autonomous/shared-worker.test.mjs) `one concurrent claim…`, `lost sync…`, `first 429 cancels…`, `a changed projection…`. Un seul droit d’émission ; une réservation sans bilan ne vaut jamais succès. |
| V3 — déploiement simulé | [Configuration](../../apps/agent/test/stop-autonomous/shared-config.test.mjs) `offline staging preserves native context…` ; [workerd](../../apps/agent/test/stop-autonomous/shared-workerd.test.mjs) `deployed entry bundle denies HTTP…`, `intercepted workerd fetch, SQLite and RPC…`. HTTP 403, mauvais Cron sans effet, huit POST anonymes exacts, redirection refusée, carnet périmé, 429 et rejeu sans renvoi. La priorité L2 se vérifie au départ, pas à l’arrivée des corps chez l’intercepteur. |

Une répétition supplémentaire du module compilé sous Miniflare, horloge réelle et sortie entièrement interceptée, a donné `RECORDED` (8/8, `noRetry`, départs de +4 à +30 ms). Clôture à 17:30 UTC, Cron simulé à +38 s. Ce ne sont pas des latences Internet.

## V4 — essai privé sur Cloudflare

L’accord couvrait une publication temporaire, un lot sans relance et le rétablissement de la veille. **Aucun ordre, compte de marché, calcul de stratégie ou lancement de journée.** L’[entrée temporaire](../../apps/agent/test/stop-autonomous/shared-probe.mjs) n’expose pas d’API. Le [propriétaire dédié](../../apps/agent/test/stop-autonomous/shared-worker.mjs) réserve les huit tentatives dans SQLite, synchronise et relit avant d’émettre. Le superviseur relit le bilan par RPC avant de journaliser son verdict. Aucun prix ni corps de réponse dans cette preuve.

- Avant publication : v3 à 100 %, retour précédent sans cible, module en veille identique, aucun accès public ni instance active. Même compte, application, namespace SQLite et image. Deux compilations identiques et contrôle `cf deploy --prebuilt --dry-run` des deux profils. Contexte natif inchangé : `79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95`.
- Version temporaire v4 à 100 % vérifiée plus de 27 minutes avant D. Un seul Cron `0 18 28 12 *`, D = 18:00 UTC. Seule la date exacte du 28 décembre 2026 est admise par ce déploiement. À S = 18:01 UTC, le plan prévoyait quatre carnets L2 prioritaires puis quatre paires de bougies 5 min closes BTC, ETH, SOL et XRP. Poids prévu, non réservé : `4 × 2 + 4 × 21 = 92`. Six connexions au plus. Départ au plus tard à S + 500 ms, réception et fraîcheur des carnets bornées à 2 s, bougies à 30 s depuis le départ.
- Une invocation planifiée sur l’offre existante. Pas d’achat ni de changement de forfait. Le solde mensuel n’est pas attesté : ne pas en déduire une facture nulle.

### Résultat et retour en veille

La seule trace planifiée, non tronquée, correspond à la bonne version et au bon Cron. `scheduledTime` = D + 49 000 ms ; horodatage de trace D + 50 255 ms, durée 2 ms dont 1 ms CPU. L’issue Cloudflare `ok` décrit le traitement du Cron, **pas** une réussite de marché. Aucun reçu du superviseur : le refus initial précède le premier RPC et la journalisation du verdict. Ce n’est pas une erreur Hyperliquid.

Pour accepter `TICK`, il faut `scheduledTime ≤ at ≤ D + 45 000`. Aucun `at` ne peut satisfaire ces conditions. Le rejeu hors ligne à l’heure planifiée puis à celle de la trace rend `EXPIRED` dans le modèle et `REFUSED` dans le Worker avant tout accès au propriétaire. **Zéro départ sur les huit prévus** d’après le chemin de code vérifié, et non d’après un compteur du fournisseur. Taux de réussite, 429 et latence réseau non mesurables. Aucune relance.

Le contrôle de propriété a précédé le repli automatique. Veille v5 vérifiée à 18:02:03,500 UTC, puis à 18:02:24,020 et 18:03:35,518. Module identique à v3, déploiement à 100 %, aucune cible annoncée, configuration sans Cron, aucun gestionnaire planifié ni alarme dans le module, observabilité temporaire retirée, URL et prévisualisations désactivées. `cf` 1.1.0 n’offre pas de liste indépendante des Cron. Aucune instance active ou en démarrage ; seule l’ancienne instance arrêtée demeure. L’inventaire SQLite reste limité à l’objet historique. L’export en lecture seule du nom de la sonde a renvoyé **HTTP 500 côté Cloudflare**, sans fichier ; il ne prouve ni l’existence ni l’absence d’une base. Pas de preuve SQLite à revendiquer.

La [qualification précédente](paper-stop-autonomous-qualification-2026-12-27.md) avait observé +38 s : le décalage n’est pas constant. Le premier créneau n’a pas été relancé. L’essai ci-dessous relève d’une nouvelle revue et d’un accord distinct.

## Réveil anticipé

28 décembre 2026 UTC · P2.1z7b · code `5c18f97` · [Amendement](../../models/paper-stop-autonomous-shared.md#amendement-2026-12-28--p21z7b-réveil-anticipé) · [Mesures expurgées](evidence-paper-stop-autonomous-shared-early-2026-12-28.json)

**Complément du 29 décembre à 23:03 UTC.** La [comparaison distante](paper-stop-autonomous-standby-2026-12-29.md) a retrouvé le Cron `14 19 28 12 *` sur le propriétaire en veille v7, sans gestionnaire planifié dans le module. La programmation n’a pas été modifiée pendant cette inspection.

**30 décembre.** [Cron retiré du propriétaire v7](paper-stop-autonomous-cron-2026-12-30.md) sans redéploiement.

**V4 : `RECORDED`, huit lectures sur huit, sans 429 ni renvoi.** La version privée v6 a été vérifiée à 18:47:44,726, plus de 26 minutes avant l’unique Cron `14 19 28 12 *`. Même image, même namespace, nouveau propriétaire. Le réveil à 19:14 UTC ne déplace ni la clôture D = 19:15 ni les lectures à S = 19:16. `scheduledTime` à 19:14:45,000 puis `TICK` du propriétaire à 19:14:45,533. Réservation unique des 92 unités. Envoi à partir de S, dernière réponse à S + 215 ms, confirmation du superviseur à S + 234 ms.

| Actif | Carnet : délai | Âge du carnet à réception | Bougies : départ après S | Bougies : délai |
|---|---:|---:|---:|---:|
| BTC | 113 ms | 794 ms | 0 ms | 176 ms |
| ETH | 126 ms | 807 ms | 0 ms | 195 ms |
| SOL | 133 ms | 814 ms | 113 ms | 92 ms |
| XRP | 130 ms | 811 ms | 126 ms | 89 ms |

Le délai est celui mesuré du départ logique à la réception du corps décodé par le Worker, pas une mesure de paquet IP. Les quatre carnets partent à S. Les deux dernières requêtes de bougies attendent une connexion, sans dépasser les 500 ms. Chaque paire couvre 19:05 à 19:15, fin exclue. Les horodatages des carnets ne sont pas les temps de départ. Le maximum de 814 ms respecte la limite de 2 s.

**Vérification indépendante.** Une seule invocation planifiée et deux RPC réussis (`probe`, `projection`) sur le même objet. Après retour en veille, export par nom, puis par namespace et identifiant des RPC : deux bases identiques de 12 288 octets. SQLite en lecture seule : intégrité, seule table `shared_probe`, une seule réservation, `DISPATCH`, huit `RESULT` distincts puis `SEAL`. Recalcul indépendant des identités, poids et délais ; [rejeu du bilan](../../apps/agent/test/stop-autonomous/shared-worker.mjs) conforme au superviseur. Pas de prix archivés ni de rejeu économique. La liste des objets ne montrait encore que l’objet historique à 19:19:21 ; ne pas en déduire une absence de données, les deux exports attestent leur présence.

**Fermeture.** v7 privée à 100 % vérifiée à 19:16:24,372 puis de nouveau à 19:16:46,989, 19:17:34,732 et 19:19:21,622. Module identique à v5, aucune cible annoncée, configuration sans Cron, aucun gestionnaire planifié ni alarme dans la version de veille. Même limite de lecture des Cron dans `cf` 1.1.0 que précédemment. Aucun conteneur actif ou en démarrage. Aucun achat, pilote de 24 h, transfert D1/R2 ni [retrait d’instance](paper-stop-autonomous-retirement-2026-12-27.md). Le résultat ne mesure pas la capacité sur une journée et ne signe pas les pièces d’admission DAY.

### Vérifications locales du réveil anticipé

- V1 — [Calendrier](../../models/paper-stop-autonomous-shared.test.ts) `wakes in the previous UTC hour…`, `only the previous Cron minute…` ; [acteur](../../models/paper-stop-autonomous-shared.machine.test.ts) `accepts second 49…`. Seul `scheduledTime` dans la minute précédant D est recevable, avec une réception causale au plus tard à D + 45 s.
- V2 — [Worker](../../apps/agent/test/stop-autonomous/shared-worker.test.mjs) `waits only until S…`, `logs early refusal…`, `lost sync…`, `late timer…`. L’ancien déclencheur donne `REFUSED` sans RPC ; le même décalage de +49 s dans la minute précédente laisse 71 s avant S. L’attente tient compte du temps déjà écoulé.
- V3 — [Configuration](../../apps/agent/test/stop-autonomous/shared-config.test.mjs) `preserved namespace and native image…` ; [workerd](../../apps/agent/test/stop-autonomous/shared-workerd.test.mjs) `intercepted workerd fetch…`. Deux compilations identiques, passage de 17:59 à 18:00 vérifié, repli précompilé identique à v5. Répétition locale en temps réel à 18:41 UTC avec sortie interceptée : 8/8, départs de +68 à +282 ms. Ce sont des mesures locales.

Reproduction ciblée : `pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-shared` (11 tests) et `pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/{shared-config,shared-worker,shared-workerd}.test.mjs --maxWorkers=2` (24 tests), après compilation des modèles. `pnpm check` et régression globale : 20/20 tâches, 1 902 tests modèles, 2 253 agent réussis et 27 ignorés, 319 backtest réussis. Lint : deux avertissements CSS antérieurs. Aucun nouvel essai distant autorisé.

## Reproduction hors ligne du premier créneau (`6e7f448`)

Depuis la racine, avec les dépendances du dépôt installées, en Bash ou Zsh :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-{egress,network-budget,shared,release}
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-autonomous-{market,transport,release-admission}.test.mjs test/stop-autonomous/{shared,journal,runtime,link,network-collector,network-store,workerd,qualification-config} --maxWorkers=3
```

99 tests modèles et 285 tests agent ciblés réussis. Régression `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` (environnement filtré, quatre workers Vitest) : 20/20 tâches chacun ; 1 900 tests modèles, 2 247 agent réussis et 27 ignorés, 319 backtest réussis. `pnpm lint` : deux avertissements CSS antérieurs. Audit production : 4 vulnérabilités faibles, 21 modérées, aucune élevée ou critique. Ne pas rejouer le créneau distant.
