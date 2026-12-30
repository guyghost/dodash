# Revue — Préparer le déploiement privé du pilote paper C (2026-12-27)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [modèle](paper-stop-autonomous-release.md). Publication privée inerte optionnelle sur accord spécifique. **Ni accès marché ni lancement approuvés.**

- **Frontière d’autorité.** L’audit du 26 décembre est un prérequis technique de P2.1z, pas une signature de lancement. Fixer la référence de ce résultat, vérifier son rapprochement privé, puis vérifier sa liaison au candidat signé empêche de substituer le JSON public à une preuve complète. Ne pas changer le sens de `READY` ni faire de `prepare` une commande. Les rôles de confiance ne sont pas fournis par le dossier. L’infrastructure réelle d’émission des reçus reste à établir.
- **Pureté et compatibilité.** La machine de préparation ne peut pas activer la machine économique. Les contrôles d’I/O restent dans les adaptateurs, les règles de trading dans P2.1z. Banc historique, pilote d’observation et simulation restent séparés. Le résultat `MATCH` ne se transfère pas automatiquement à l’artefact destiné au pilote.
- **Risque temporel.** Ne pas déployer le pilote en changeant simplement le `fetch` du simulateur : sa barrière `Promise.all` peut immobiliser les carnets pendant six échéances. Le plafond de [six connexions en phase initiale](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections) inclut aussi les autres connexions concernées. L’ordre de remise et la marge de 500 ms sont des obligations, pas des déductions de la réservation. Une [alarme](https://developers.cloudflare.com/durable-objects/api/alarms/) peut être rejouée ou tardive ; une seule est programmée par objet. Les [invocations bornées](https://developers.cloudflare.com/workers/platform/limits/#duration) ne remplacent ni le bail ni un superviseur indépendant.
- **Risque réseau.** [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits) documente 1 200 unités REST par minute par IP, `l2Book` à 2, autres `info` à 20, supplément par 60 éléments pour `candleSnapshot`. L’arrondi à la tranche supérieure est une réserve interne, pas une affirmation de facturation. La charge propre estimée ne garantit pas la capacité de l’IP. Une [offre d’IP dédiées Cloudflare](https://developers.cloudflare.com/smart-shield/configuration/dedicated-egress-ips/) ne prouve pas qu’elle s’applique aux sous-requêtes de ce Worker ou à ce compte. Ne rien acheter ; exiger une sortie et une enveloppe attestées, sinon bloquer le marché.
- **Exploitation.** Un Worker supplémentaire sans cible peut être vérifié sans déclencher le conteneur. Le coût de stockage et les droits restent à contrôler. Un journal local n’est pas durable à travers la destruction du conteneur ; une connexion locale n’est pas une mesure de la cible. Tester le chemin de panne autant que le nominal. V1–V3 ne produisent aucune des six attestations ; V4 confirme la veille, pas la tenue d’une journée ni la rentabilité. Le 31 janvier reste exclusif avec `STOP_DAY`.

## Revue de l’amendement du 2026-12-27 — P2.1z3

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. La création distante nécessite un accord explicite couvrant aussi le stockage d’une image. Ce verdict ne le remplace pas.

- **Pas de migration.** L’inventaire du 27 décembre montre onze Workers `dodash-paper-*`, dont le banc, mais aucun candidat autonome. Le compte et son registre sont réutilisables, pas le namespace ni les autorisations du banc. Refaire l’inventaire avant création. Une modification concurrente ne doit jamais provoquer de restauration d’un autre programme.
- **Choix irréversible à la création.** Le [guide Cloudflare](https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/) impose une image nommée, la taille au démarrage et le plafonnement en code. Le schéma de Wrangler 4.173.1 distingue bien ces deux configurations. L’absence de tout appel de démarrage dans les deux profils est plus restrictive que la limite d’une instance pour cette phase uniquement. Elle ne démontre pas l’unicité future du moteur actif. Si la politique n’est pas disponible, ne pas basculer implicitement sur l’ancienne.
- **Stockage.** L’image locale vérifiée fait 328 018 599 octets. La borne locale n’est pas une garantie tarifaire. Accepter le coût éventuel de cette image sur l’offre existante n’autorise ni nouvel abonnement ni consommation du marché ; le [budget d’exécution](../docs/operations/paper-stop-autonomous-budget-2026-12-27.md) reste distinct. L’image peut rester au registre si la publication du Worker échoue.
- **Preuve et panne partielle.** La comparaison du manifeste, du code et des liaisons précède le constat `DEPLOYED`. Le Worker peut précéder l’application ; ne pas relancer un déploiement incertain. Le contrôle doit être passif, sans créer un objet pour le sonder. L’acteur existant couvre les refus et les états stables ; aucune nouvelle transition économique ni modification du calendrier. Ni le succès du dépôt d’image ni celui de la création en veille n’autorise l’activation.

## Revue de l’amendement du 2026-12-28 — P2.1z5

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. La [revue du collecteur](paper-stop-autonomous-network.review.md) explicite le contrôle supplémentaire de `BUDGET`. Il restreint la production d’un justificatif par le vérificateur de publication, sans ajouter de droit au diagnostic, de rôle de confiance dans le paquet ni d’effet réseau. Vérifier en particulier le refus d’une pièce opaque signée et d’une observation fournie avec la commande, y compris si les cinq autres pièces concordent.

## Revue de l’amendement du 2026-12-28 — P2.1z7

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**. La [revue du profil partagé](paper-stop-autonomous-shared.review.md) impose une preuve positive distincte et une observation indépendante. Tester les substitutions dans les deux sens et les preuves hybrides ; aucune inférence à partir d’un échec du profil fixe. La validation de la pièce signée ne remplace ni les autres pièces ni la permission d’exploitation.

## Revue de l’amendement du 2026-12-28 — P2.1z10a

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** avec accord humain le 28 décembre. La [revue EARLY](paper-stop-autonomous-early.review.md) exige de figer taille et liaisons avant qualification. Refuser toute promotion d’une preuve `standard-2` ou ARM, tout redimensionnement en cours et tout second moteur simultané. Le prix du conteneur ne prouve pas le coût total ; les validations de publication et de marché restent distinctes. Pas de modification des profils existants.

## Revue de l’amendement du 2026-12-29 — P2.1z10b

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. L’exception [V6-CF](paper-stop-autonomous-early.review.md) est limitée à deux nouveaux Workers de test, une application et une image épinglée. Aucun droit de modifier la paire candidate ou les autres services. Vérifier avant publication la possibilité de rendre inertes les deux Workers sans retirer leurs namespaces. En cas d’effet incertain : aucune relance, conserver l’état et contrôler la fermeture. Le régime d’admission et la preuve de qualification du pilote restent inchangés.

## Revue de l’amendement proposé du 2026-12-29 — P2.1z10d

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. La [revue de V6-D](paper-stop-autonomous-early.review.md) limite l’exception aux deux Workers privés du banc v2 et à deux objets neufs. La preuve d’identité des ressources, l’image déjà publiée, l’état des anciennes bases et la préparation des deux replis sont des préconditions, non des contrôles facultatifs après publication. Refuser toute dérive plutôt que créer une autre application ou republier l’image. Une mutation incertaine exige une inspection et non une répétition. Aucun changement de l’autorisation du pilote, même sur succès.

## Revue de l’amendement proposé du 2026-12-29 — P2.1z10g

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. L’exception [V6-G](paper-stop-autonomous-early.review.md) est limitée au banc privé existant en veille v4. L’accord sur les tentatives précédentes est épuisé. Vérifier la parité des deux versions de repli, les identités des quatre objets, le digest et l’absence de concurrence avant publication. Contrôle, puis propriétaire au retour en veille. Déploiement d’exploitation, accord de créneau et retrait des instances restent distincts.

## Revue de l’amendement proposé du 2026-12-29 — P2.1z10h

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. [H3](paper-stop-autonomous-release.md) requiert un accord explicite sur la création du seul compartiment privé vide.

- **Effet borné.** La création réserve un nom dans le compte et les contrôles peuvent entraîner des opérations facturables. Ni lecture du contenu d’un compartiment tiers, ni écriture de message pour tester, ni changement de politique pour rendre le résultat conforme. Vérifier les domaines et le contenu du compartiment créé. En présence d’un homonyme ou d’un résultat ambigu, arrêter et rendre compte.
- **Limites.** La confidentialité publique ne démontre pas la séparation des accès internes. Avant V7, il faudra établir les permissions du contrôle, l’indépendance du STOP et le repli des liaisons [OWNER](../apps/agent/test/stop-autonomous/early-control/cloudflare.config.ts) et [WATCH](../apps/agent/test/stop-autonomous/early/cloudflare.config.ts). Aucun déclencheur ou Worker provisoire ne découle de cet accord. Le profil de recherche et les services historiques restent en place.

## Revue de l’amendement proposé du 2026-12-29 — P2.1z10i

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. [I3](paper-stop-autonomous-release.md) exige en plus un accord explicite pour la création du contrôle privé, des deux namespaces et l’aller-retour du Cron sur ce seul Worker.

- **Lecture.** Dans Wrangler 4.173.1, `--dry-run` seul ne consulte pas la cible. Avec `--show-diff`, une absence du champ `crons` peut reprendre la liste distante sans la comparer. Exiger une liste explicite et une seconde comparaison contradictoire. Le mode de comparaison ne contrôle pas les routes et domaines absents de la configuration locale : vérifier séparément l’exposition et le contenu du Worker.
- **Écritures.** La programmation remplace la liste entière, sans verrou de version côté client, et réapplique la désactivation des URL. Exiger l’exclusivité, le contrôle immédiatement avant mutation et un seul détenteur du droit de retrait entre opérateur et garde. Aucun effacement en cas de liste étrangère. La création peut entraîner des frais ; aucune activation de capacité de calcul ni achat autorisé.
- **Limites.** La session `cf` ne vaut pas accès Wrangler. Pas de copie de jeton ou de modification d’accès par l’application. Toute incertitude sur le compte, la liste, la confidentialité ou le repli suspend le test. Même vérifié, ce contrôle reste inerte et ne vaut pas preuve pour les versions définitives. Les règles de [retrait historique](../docs/operations/paper-stop-autonomous-retirement-2026-12-27.md) restent inchangées.

## Revue de l’amendement proposé du 2026-12-29 — P2.1z10j

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. [J_REMOTE](paper-stop-autonomous-release.md) requiert une autorisation explicite des deux retraits et la confirmation de l’exclusivité pendant l’opération.

- **Attribution.** Horaires concordants avec la [sonde](../docs/operations/paper-stop-autonomous-shared-2026-12-28.md) et le [banc](../docs/operations/paper-stop-autonomous-x64-receipts-2026-12-29.md). Modules de veille identiques aux empreintes publiées, sans gestionnaire planifié. Les références du compte et les sources examinées ne montrent pas de consommateur des réveils ; la correspondance par préfixe avec un autre Worker est insuffisante.
- **Limite.** Aucun verrou atomique entre la comparaison et le remplacement de toute la liste. Une fenêtre exclusive est indispensable, même avec deux témoins. La réapplication de la désactivation des URL est la seule autre écriture permise. En cas de retour ambigu, ne pas déduire le succès de la sortie CLI ni réessayer ; les retraits ne forment pas une transaction.
- **Isolation.** Procédure unique hors application, aucune décision d’état du pilote. Ne pas généraliser l’outil I3 ni changer les profils de repli. Aucun effet sur les douze émetteurs, l’accord d’exploitation, la qualification V7 ou les conditions de retrait des anciennes instances.

## Revue de l’amendement proposé du 2026-12-30 — P2.1z10l

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine. [L3](paper-stop-autonomous-release.md) nécessite en plus l’autorisation explicite des neuf créations privées et l’exclusivité sur les noms visés.

- **Capacités.** Aucun besoin d’une clé ou de l’accès au compartiment pour comparer des projections. N’accorder ni permission IAM ni liaison aux Workers existants. Un export nommé ne rend pas ses appels indépendants de l’administration du compte. Sans détenteurs, sources séparées et preuve des droits effectifs, l’exploitation reste bloquée. Aucun des services ne doit contacter le pilote ou signer une décision.
- **Isolation des produits.** Le compilateur actuel distingue les profils de contrôle sans conteneur des propriétaires avec image. Limiter l’extension aux neuf profils exacts, sans accepter un préfixe générique, réutiliser le contrôle des artefacts et refuser tout fichier ou ressource inattendu. Comparer les octets préparés puis servis, pas seulement les noms. Vérifier la stabilité des profils historiques. Les essais RPC par liaison existent uniquement sous workerd local.
- **Séquence.** Opération manuelle ponctuelle hors produit, aucune transition de l’acteur de publication. `cf deploy` n’est pas un verrou de création exclusive : nouvelle lecture avant chaque effet, contrôle immédiat après et arrêt au premier doute. Écarter toute référence entrante préexistante. Les variations d’activité hors paper ne dispensent pas de contrôler les versions, configurations et références. Un lot partiel ne donne aucun droit de relancer, supprimer ou compléter hors accord.
