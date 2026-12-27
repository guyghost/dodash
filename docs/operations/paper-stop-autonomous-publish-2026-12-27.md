# P2.1z3 — Première publication privée du pilote paper C

27 décembre 2026 · [Amendement](../../models/paper-stop-autonomous-release.md) · [Revue](../../models/paper-stop-autonomous-release.review.md) · [Mesures expurgées](evidence-paper-stop-autonomous-publish-2026-12-27.json)

**`dodash-paper-autonomous` est déployé en veille sur le compte Cloudflare existant.** Version 1 exclusive, créée à 21:22:18 UTC. Les 100 % indiquent qu’il n’y a pas de partage entre versions, pas que le service reçoit du trafic. Zéro cible, zéro instance, aucun objet créé. Le moteur n’a pas été démarré sur Cloudflare. Aucun accès marché, ordre, nouvelle offre, clé de trading ou changement de programme existant.

## V5 — Préparation de la publication

- La [configuration](../../apps/agent/test/stop-autonomous/cloudflare.config.ts) utilise la [politique de planification Durable Object](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/) dès la création, sans migration du banc historique. `base` est la seule image nommée. La taille et la limite d’instances ne sont plus des champs statiques. Les modules [veille](../../apps/agent/test/stop-autonomous/dormant.mjs) et [repli](../../apps/agent/test/stop-autonomous/rollback.mjs) n’ont aucun chemin de démarrage. Aucun des deux ne constitue une implémentation active.
- Compte et permissions d’écriture Workers et Containers vérifiés via `cf` 1.1.0. Capacité contrôlée pour une `standard-2` ; nom libre pour le Worker, l’application, le namespace et le dépôt d’image. Une seule image Linux amd64 non privilégiée, 328 018 599 octets localement. Un seul envoi au registre, manifeste de 1 622 octets, même digest que les deux constructions locales. Le dépôt a été accepté sur le forfait existant. Cette observation ne mesure ni le prix du stockage ni le budget du pilote.
- [Préparation](../../apps/agent/test/stop-autonomous/stage.mjs) avec Node 22.23.3 et Wrangler 4.173.1 : deux constructions de chaque profil avec compte fictif, puis deux avec référence réelle. Comparaison des quatre fichiers de sortie de chaque profil : seule la référence de registre change entre comptes. Les empreintes de configuration, de repli et d’assemblage sont donc recalculées. Les modules restent identiques. Les profils préassemblés ont également passé `cf deploy --prebuilt --dry-run` avant l’unique création du service. Le diagnostic historique en ligne de commande reste local et n’accepte pas d’ordre de publication.
- [Tests de configuration](../../apps/agent/test/stop-autonomous/config.test.mjs) : `stage uses a placeholder…`, `has one pinned named image…`, `no activation profile…`. [Runtime local](../../apps/agent/test/stop-autonomous/workerd.test.mjs) : `real workerd SQLite fragments…`, dont refus HTTP des deux versions. [Réducteur](../../models/paper-stop-autonomous-release.test.ts) : `cannot substitute staged bytes…` ; [acteur](../../models/paper-stop-autonomous-release.machine.test.ts) : `matches the reducer…`. Les six fichiers de rejeu reconstruits à partir des deux originaux privés sont identiques aux trois étapes. Le `MATCH` concerne uniquement [l’essai synthétique antérieur](paper-stop-market-clock-remote-checkpoint-2026-12-26.md).

## V6 — Observations Cloudflare sans appel au pilote

Les inventaires à 21:22:37 et 21:23:29 UTC donnent les mêmes résultats. Les relevés du plan de contrôle ont été effectués sans contacter une URL du service, appeler `inspectDormant`, créer un objet ou réveiller le conteneur.

| Ressource | Avant → après | Contrôle |
|---|---:|---|
| Workers | 42 → 43 | Noms, identités et dates de modification des 42 autres inchangés, dont les 11 Workers paper précédents. |
| Applications Containers | 4 → 5 | Identités et configurations antérieures inchangées. Politique `durable_object`, SSH désactivé sur le nouveau service. |
| Namespaces Durable Objects | 18 → 19 | Nouveau namespace SQLite avec conteneur, associé à `AutonomousOwner`. Liste d’objets vide. |
| Dépôts d’images | 10 → 11 | Un nouveau dépôt, une étiquette ; image sélectionnée par son digest et non par l’étiquette. |

- `cf workers deployments list` et `cf workers versions get --include modules` : une version à 100 %, identifiant conforme au retour du déploiement. Un seul module `dormant.js`, **740 octets identiques** au module préparé. Liaisons `OWNER`, `VERSION`, `IMAGE` uniquement. La référence de `base` est celle de la version Worker ; l’application seule ne rapporte pas ce digest avec cette politique. `workerVersionSha256` est l’empreinte de l’identifiant privé, pas celle du code.
- `cf workers get` : sous-domaine et prévisualisations désactivés, aucun domaine ni consommateur de file référencé. Aucune URL de version. Le constat sans route ni Cron repose aussi sur la création neuve, la liste `triggers` vide, le retour `No targets deployed` et l’absence de gestionnaire planifié dans les octets téléchargés. Pas d’inventaire indépendant de toutes les routes de zone.
- `cf containers applications list`, `cf containers applications instances list`, `cf durable-objects namespaces list` et `cf durable-objects namespaces objects list` : association du namespace vérifiée, aucune erreur de santé signalée, zéro instance en démarrage ou active, listes d’instances et d’objets vides. Les inventaires, versions, applications, objets et modules ont été comparés sur deux lectures.
- L’acteur a reçu la preuve privée `DEPLOYED` après contrôle. Résultat **`dormant / BLOCKED`** : publication confirmée, autorisation d’exécution absente. Aucun repli distant nécessaire. Le repli préparé conserve le namespace et retire la méthode d’inspection. L’autorisation de création est consommée : ne pas redéployer sur la base de cette note.

## Contrôles et suite

`pnpm check` et régression globale : 20 tâches réussies sur 20 chacune. Modèles : 1 801 tests réussis. Agent : 2 002 réussis, 27 ignorés, dont les tests ciblés de préparation exécutés aussi séparément (42 réussis). Backtest : 319 réussis. Biome ciblé et scan des secrets réussis ; lint global sans erreur, deux avertissements CSS de spécificité existants. Audit de production : 4 vulnérabilités faibles, 21 modérées, aucune élevée ou critique.

Prochaine décision séparée : qualifier sur cible un profil privé synthétique avec un propriétaire unique, une seule `standard-2` possible, Internet désactivé, arrêt indépendant, supervision, reprise et rapprochement, puis retour en veille. Refaire les preuves pour chaque nouvelle version. Le [quota de sortie réel](paper-stop-autonomous-budget-2026-12-27.md), le dossier signé, les six attestations, l’exclusivité du calendrier et l’autorisation du pilote de 24 h restent à établir. Rien n’est programmé.
