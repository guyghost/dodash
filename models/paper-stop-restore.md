# P2.1k — Reprise du portefeuille C après destruction du conteneur

Statut : normatif (2026-12-23), sous réserve de validation humaine. Banc synthétique privé uniquement.

## Constat

[La preuve P2.1j2](../docs/operations/paper-stop-container-retry-2026-12-23.md) valide deux livres en mémoire dans un processus unique. SQLite ne contient que le verdict et les projections. Le [moteur](../apps/agent/scripts/paper-stop-collector-engine.mjs) dépend de `previous`, `last` et `history`. Une simple liste de positions ne permet pas de reprendre. Le dernier pas a pris 6,159 s : la protection publiée ne doit pas disparaître pendant le calcul suivant.

## Résolution pure et effets

`resolvePaperStopRestore(state, event) → state`, `paperStopRestoreMachine` XState v5. État de contrôle compact, horloge entière UTC non décroissante. Le Durable Object SQLite détient les instantanés et les réservations ; aucune décision économique dans workerd. Même scénario synthétique, même heure virtuelle, mêmes références que [P2.1j](paper-stop-container.md).

- `idle + RESERVE_12 → computing12` : réserver la première exécution avant démarrage. Premier processus Node 22.23.3 Linux x64, identifiant de démarrage aléatoire, douze pas. `SAVE_12 → saved` après validation et écriture atomique du contrôle, de la protection SOL LONG et de l’instantané intégral. Synchroniser avant destruction volontaire du conteneur. `STOPPED_12 → offline` seulement après confirmation d’arrêt.
- `offline + RESERVE_13 → computing13` : relire depuis SQLite, vérifier intégrité, version et rattachement au scénario, puis réserver durablement un seul nouveau calcul. Second processus distinct, sans volume partagé, reçoit uniquement la sauvegarde comme état antérieur. Refuser toute reconstruction par douze pas. Restaurer la révision 12, vérifier son empreinte et le connecteur, n’appliquer qu’un seul pas synthétique. `SAVE_13 → restored` après contrôle de la seconde identité, du parent et du résultat à plat ; synchroniser le livre complet 13 et conserver le 12. `STOPPED_13 → ended` uniquement après arrêt et concordance des deux livres.
- Pendant `computing13`, une lecture témoin de la protection durable avant publication doit encore retourner la révision 12. Après publication, la même lecture retourne 13 sans position. Aucun effet de marché ; ceci ne mesure pas une cadence L2.
- `STOP` ou `RECOVER` avec tentative incertaine → `halted` (`STOP` ou `LOST`), jamais de renvoi. Après rechargement au point sûr `offline`, la seule transition de calcul permise est `RESERVE_13`. `FAIL`, horloge, délai, parent, séquence, identité ou preuve invalides → `failed` avec code fermé. États terminaux stables, RESET hors session seulement. Toujours arrêter le conteneur sur erreur. Aucun retry du POST, seuls les GET de disponibilité sont répétables dans le délai.

## Invariants

1. Instantané JSON versionné borné à 1 Mio, révision, origine, livre C complet (quatre poches, configuration, protections et séries), dernier lot et historique brut de raccordement. Conserver les octets et leur SHA-256 hors du disque éphémère. Vérifier les empreintes des livres et les instantanés contre un témoin Node local avant utilisation. Pas de corps de sauvegarde dans les logs ni de changement du contrat du collecteur existant.
2. Transaction SQLite conditionnelle sur état attendu, unicité par révision, synchronisation avant effet. Une réservation incertaine interdit une seconde émission ; perte de l’accusé de réception ≠ autorisation de recommencer. Une interruption avant sauvegarde ne garantit pas la progression.
3. Après validation locale, si autorisé : nouvelle image minimale épinglée, banc privé `dodash-paper-stop-container` uniquement, singleton distinct du témoin P2.1j conservé. Un Cron temporaire le 23 décembre 2026 UTC, admission P2.1j2, marge ≥20 min après publication. Deux démarrages successifs au maximum, une seule instance à la fois, cinq minutes maximum chacun. Sans Internet dans le conteneur, SSH, URL publique, secret, accès au marché, ordre, modification des portefeuilles actifs ou activation continue.
4. Retirer le déclencheur et l’admission même en cas d’échec. Vérifier état inactif, service privé et témoins conservés. Comparaison indépendante de l’export SQLite obligatoire pour conclure ; sinon `UNVERIFIED`. Aucun nouvel essai automatique ni changement de forfait.

## Vérification requise

- V1 — tests nommés du cœur et de l’acteur : trajectoire complète, transitions interdites, délai, doublons, perte, veto et reprise au seul point sûr.
- V2 — deux processus distincts Node puis Docker sans réseau ; identité différente, douze puis un pas, parité avec le calcul continu, refus de sauvegarde tronquée, altérée ou étrangère et de connecteur incorrect. Régression du collecteur et du banc initial.
- V3 — simulation Worker + SQLite : ordre des écritures et appels, relecture après destruction, protection avant/après, double livraison, panne de synchronisation, arrêt et refus HTTP.
- V4 — si autorisé, essai privé unique, export SQLite et rapprochement indépendant des deux instantanés, réservations, identités et publications ; rapport des durées, vérification de fermeture et des limites.

## Amendement 2026-12-23 — P2.1k2, livraison avant arrêt et diagnostic par phase

Statut : normatif (2026-12-23), sous réserve de validation humaine. [Essai P2.1k](../docs/operations/paper-stop-restore-2026-12-23.md) : 80,028 s de RESERVE_12 à FAIL, aucune sauvegarde. Le serveur quitte après `res.end`, sans attendre la lecture par le Worker. Une perte en transit est possible mais non démontrée.

1. Serveur de reprise uniquement : `WAITING + POST → USED` avant tout calcul. Garder le processus en vie après réponse jusqu’à destruction par le contrôleur ou échéance absolue de 285 s. Tout autre POST de calcul est refusé. Pas de nouvelle tentative ni d’appel d’acquittement : la destruction suit la synchronisation SQLite en succès, le nettoyage reste obligatoire sur erreur. Conserver l’ancien banc de parité et les CLI.
2. Observer sans changer les décisions de `resolvePaperStopRestore` : réservation, démarrage, disponibilité, POST, statut HTTP, lecture bornée (enveloppe ≤ 2 Mio), décodage UTF-8/JSON, vérification de la taille et de l’empreinte, preuve, transaction, synchronisation, arrêt, relecture. Tracer révision, phase, heure, statut et volumes pertinents seulement. Distinguer réponse moteur en erreur, transport sans réponse, flux incomplet, format, intégrité, stockage et arrêt. Codes fermés ; ni exception brute ni instantané. Garder la première phase fautive si le nettoyage échoue ; le journal de contrôle reste souverain. Une erreur de télémétrie ne donne jamais droit de réémettre.
3. Après validation, si autorisé : même banc privé, nouvelle image épinglée et nouvel objet isolé `P2.1k-v2`, sans toucher aux deux témoins. Un créneau, marge ≥20 min, mêmes plafonds et repli que V4. Exiger deux processus, deux instantanés complets comparés aux témoins, six transitions et les deux lectures de protection pour confirmer la reprise. En cas d’échec, exporter le dernier état stabilisé, rester en veille, sans relance.

V5 — tester la survie du serveur après réponse, le refus d’un second calcul et la fermeture explicite ; rejouer les deux processus Docker sans réseau. V6 — injecter coupure avant en-têtes, flux tronqué, dépassement, JSON invalide, erreur moteur, rejet de preuve, erreur de transaction/synchronisation et d’arrêt ; contrôler le diagnostic expurgé et l’absence de renvoi. V7 — vérifier en cas d’essai autorisé le journal, les traces, la conservation des témoins et la fermeture, sans attribuer rétroactivement une cause au premier échec.
