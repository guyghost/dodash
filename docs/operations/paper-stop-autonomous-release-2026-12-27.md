# P2.1z2 — Préparation locale du pilote paper C

27 décembre 2026 · [Modèle](../../models/paper-stop-autonomous-release.md) · [Revue](../../models/paper-stop-autonomous-release.review.md) · [Résultat expurgé](evidence-paper-stop-autonomous-release-2026-12-27.json)

**`staged / BLOCKED` : les fichiers sont prêts à être examinés, pas à lancer le pilote.** L’image, le Worker privé en veille et sa version de repli sont reproductibles localement. `workerVersion` vaut `null`. Aucune publication, aucun appel au marché, aucun achat, aucune attestation émise et aucun lancement. Le `MATCH` porte sur le [scénario synthétique historique](paper-stop-market-clock-remote-checkpoint-2026-12-26.md), pas sur la nouvelle image en production.

## Ce qui a été vérifié

| Essai | Résultat | Ce que l’essai ne démontre pas |
|---|---|---|
| Qualification du 26 décembre | Deux originaux SQLite distincts, mêmes octets ; six fichiers reconstruits identiques au rejeu précédent. | Ni nouvelle observation Cloudflare ni autorisation de réutiliser le créneau. |
| Transport injecté | Huit départs réservés ensemble, priorité aux quatre carnets, pic de six attentes d’en-têtes ; 28 réponses L2 sur sept créneaux, malgré des bougies à 30 s. | La capacité d’une IP réelle ou le délai réel des en-têtes. |
| Moteur C natif et journal local | C1–C13 : bougie SOL retardée de 30 s, six échéances supplémentaires servies, vente à +35 s pendant le calcul, effets financiers concurrents écartés. Le rejeu depuis zéro confirme le livre ; STOP le préserve. | Une campagne complète ou une mesure de performance financière. |
| Clôture à plat | 288 publications, 1 152 décisions sans opération, `FINISH` puis `COMPLETE`. Accusé périmé et absence de seconde lecture refusés. | Calculateur et réponses d’audit substitués pour tester le contrat. Les [simulations natives de 24 h et 48 h](paper-stop-autonomous-2026-12-26.md) utilisaient le chemin antérieur. |
| Linux amd64 | Deux constructions identiques ; trois vecteurs conformes à l’oracle SWI, puis trois révisions et une vente SOL. Aucun conteneur de sonde restant. | Pas une attestation `NUMERIC_PARITY` sur cible. Le passage à minuit (18 révisions, trois ventes) a été testé sur les modules assemblés exécutés sur l’hôte. |
| `workerd` local | SQLite réel, payload en deux fragments, un réveil en double et un anticipé sans effet, quatre lectures simulées, C1 confirmée, STOP, alarme effacée, une destruction demandée. GET et POST refusés avec HTTP 403. | Horloge et livraisons d’alarme injectées, calcul natif côté hôte via liaison de test. `local.armed` désigne l’alarme du banc avant son effacement, **jamais** l’armement du pilote. |

## Lecture des preuves

**V1 — Qualification et admission.** Le [vérificateur](../../apps/agent/scripts/paper-stop-autonomous-release-proof.mjs) relie les originaux aux fenêtres de capture, à la cible, aux racines, au témoin, à la vente, à la chronologie et au [rapport indépendant](evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json). `remoteHash` est le SHA-256 des octets du rapport, pas celui de l’export, de SQLite ou du livre. Un contrôle Python séparé a retrouvé l’intégrité des trois bases (deux sources et le journal reconstruit), les deux alarmes absentes et les six mêmes fichiers. Les dates de fichier ne prouvent pas à elles seules la provenance. Sans originaux conservés par l’opérateur, ne pas recréer une paire par copie.

- [Machine](../../models/paper-stop-autonomous-release.machine.test.ts) : `matches the reducer for a dry run…`. [Réducteur](../../models/paper-stop-autonomous-release.test.ts) : `prohibits out-of-order transitions…`, `requires monotone UTC…`, `keeps vetoes stable…`, `requires exclusive calendar…` et `cannot substitute staged bytes…`.
- [Preuves](../../apps/agent/scripts/paper-stop-autonomous-release-proof.test.mjs) : `rejects a byte-identical new-inode copy…`, `cold replay bound to independent audit…`, `report alone…`. [Admission privée](../../apps/agent/scripts/paper-stop-autonomous-release-admission.test.mjs) : `one challenge…`, `rejects missing … signature`, `missing or mismatched … proof…` et `the private diagnostic reads the version from the dormant actor…`. Dix clés publiques Ed25519 distinctes, épinglées hors dossier. Les signatures éphémères n’existent que dans les tests. Aucun signataire ni canal de commande public.
- [CLI](../../apps/agent/scripts/paper-stop-autonomous-release.test.mjs) : `diagnostic has no flags for activation…`. Les deux commandes `prepare` restent `DISABLED` ; les deux CLI refusent `ARM`. Même après un constat de déploiement, l’inspection privée n’émet qu’un diagnostic.

**V2 — Cadence, quota et économie.** Le [transport](../../apps/agent/scripts/paper-stop-autonomous-transport.test.mjs) teste `collects the full first grid…`, `reserves one canonical vector…`, `reserves two connections…` et `does not deliver after 429…`. Dans le test à six connexions, les deux derniers départs ont lieu à +100 ms. L’intégration réserve deux des [six connexions en phase initiale](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections) pour les autres effets. Avec quatre places marché, une libération à +500 ms permet les huit départs ; +501 ms arrête après quatre, sans renvoi. Si les en-têtes saturent ces places, la continuité n’est pas garantie : le délai reste impératif. Le [budget](../../models/paper-stop-autonomous-egress.test.ts) couvre `rounds each response separately…`, `retains unresolved attempts…` et `refuses malformed history…`. Réserve interne : 24 unités par première série, 21 par paire, 2 par L2, soit au plus `4 × 24 + 48 × 2 = 192` par minute glissante. Les [1 200 unités par IP](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) ne sont pas un quota privatif. Les autres usagers et le coût doivent être connus. [Intégration](../../apps/agent/test/stop-autonomous/runtime.test.mjs) : `keeps six L2 slots live…`. [Image](../../apps/agent/test/stop-autonomous/image.test.mjs) : `reproducible isolated image…` contrôle exposition, risque à minuit et conservation des frais.

**V3 — Reprise, arrêt et rapprochement.** [Journal](../../apps/agent/test/stop-autonomous/journal.test.mjs) : `lost sync…`, `STOP wins racing…`, `cold export and recovery reject tampering…` ; [reprise](../../apps/agent/test/stop-autonomous/runtime.test.mjs) : `safe owner transfer…`. Le transfert de la tranche en attente et de la propriété économique est atomique après rejeu ; une tranche en cours n’est pas rejouée. [Veille](../../apps/agent/test/stop-autonomous/watch.test.mjs) : `no green or renewal…`, `monitor vetoes…`. [Contrôle](../../apps/agent/test/stop-autonomous/control.test.mjs) : `durable STOP aborts blocked work…`, `restores a consumed early alarm…`. [Clôture](../../apps/agent/test/stop-autonomous/finish.test.mjs) : `a flat 288-cycle contract…` et `no usable publication at the exact deadline…` aux deux synchronisations. [Port privé](../../apps/agent/test/stop-autonomous/engine.test.mjs) : `validate the entire durable head…` et `STOP interrupts…`. [Runtime Worker](../../apps/agent/test/stop-autonomous/workerd.test.mjs) : `real workerd SQLite fragments…`. La réconciliation réelle de 288 cycles dans la durée disponible pour une tranche et l’indépendance opérationnelle des alertes restent à mesurer. Les tranches sont bornées à 120 s et plafonnées par la veille et le bail ; aucune extension des échéances économiques.

**V4 — Simulation seulement.** [Configuration](../../apps/agent/test/stop-autonomous/config.test.mjs) : `has a pinned private image…`, `no activation profile…`. La [préparation](../../apps/agent/test/stop-autonomous/stage.mjs) exécute deux fois `cf deploy --dry-run` pour chacun des deux profils, dans des dossiers neufs avec compte fictif. Les deux versions gardent le même espace SQLite. [Veille](../../apps/agent/test/stop-autonomous/dormant.mjs) : inspection privée uniquement. [Repli](../../apps/agent/test/stop-autonomous/rollback.mjs) : pas même cette inspection. Ni route, Cron, URL de prévisualisation, démarrage du conteneur, ni import du banc actif. Les empreintes des configurations incluent le compte fictif : il faudra les recalculer avant toute publication réelle. Un écart préliminaire lors de l’assemblage du message `PUBLISH` a été corrigé avant les deux constructions concordantes.

## Contrôles du dépôt

Les 130 tests ciblés passent. Construction, typage et tests des modèles : 1 801 tests réussis. `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` : 20 tâches réussies sur 20 chacun (quatre processus Vitest au plus, sans Docker concurrent). La suite globale inclut les 130 tests ciblés : 2 001 tests agent réussis, 27 ignorés ; 319 tests backtest réussis. `pnpm lint` : deux avertissements CSS existants, sans erreur. Vérification Biome ciblée et analyse des secrets réussies.

## Reproduction locale

Depuis la racine, dépendances installées, Node 22.23.3 et Docker avec l’image de base [épinglée](../../apps/agent/test/stop-autonomous/image.mjs) disponible. Ne pas lancer Docker en parallèle de la suite globale. Le répertoire `$private` contient les trois fichiers d’origine en mode `0600`, hors Git. Ne pas publier les fichiers de travail. Ne pas désactiver les API Web du processus hôte Miniflare : les ports du banc sont injectés, les processus de calcul et les conteneurs sont isolés.

```sh
umask 077
pnpm --filter @dodash/models build
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/ \
  scripts/paper-stop-autonomous-release scripts/paper-stop-autonomous-transport --maxWorkers=2
cli=apps/agent/scripts/paper-stop-autonomous-release.mjs
node "$cli" prepare  # sortie 2 attendue, diagnostic désactivé
out=$(mktemp -d)
node "$cli" stage "$private/1.sqlite" "$private/2.sqlite" "$private/target.json" \
  "$out/stage" > "$out/result.json"
```

Le code de sortie 0 de `stage` signifie uniquement que les constructions et contrôles locaux ont abouti. Comparer `$out/result.json` au champ `diagnostic` des mesures expurgées. Le refus d’un fichier manquant ou d’un dossier de sortie déjà utilisé est volontaire.

## Avant toute suite

1. **Avant publication privée, sur accord distinct** : confirmer nom libre, droits, quotas, coût du registre et limites de stockage. `cf` 1.1.0 avertit que la planification par défaut est obsolète. Avec Wrangler 4.173.1, ajouter seulement `schedulingPolicy: "durable-object"` fait refuser `image`, `instanceType` et `maxInstances`. Vérifier la [migration](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/) sans perdre l’image épinglée, la limite d’une `standard-2` ni le repli. La [tarification des conteneurs](https://developers.cloudflare.com/containers/pricing/) ne vaut pas plafond global. Après publication autorisée, vérifier version exclusive, image, isolation, zéro déclencheur et zéro instance active ; repli inerte en cas d’écart, sans effacer le journal.
2. **Avant essai actif, sur accord distinct** : vérifier sortie réseau et capacité partagée, coûts CPU/mémoire/disque, opérations SQL et alertes. Qualifier la parité, les réveils, le STOP, la supervision indépendante et le rejeu complet sur l’artefact exact. Un changement de version ou de configuration impose de nouvelles preuves.
3. **Avant lancement** : obtenir le dossier signé, l’exclusivité du calendrier avec `STOP_DAY` et les six attestations `ARTIFACT`, `NUMERIC_PARITY`, `WATCH`, `STOP`, `BUDGET`, `APPROVAL`. Le 31 janvier 2027 est une date candidate, pas une réservation. Le continu reste hors périmètre.
