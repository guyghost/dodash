# Pilote C — qui vérifie et qui signe sur Cloudflare ?

**30 décembre 2026 — les [neuf diagnostics privés](paper-stop-autonomous-services-2026-12-30.md) sont déployés, pas les signataires.** Aucun appelant, accès aux justificatifs réels, droit de signature ou accord de démarrage. L’organisation ci-dessous reste proposée : ni les trois responsables humains ni les identités opérationnelles des services ne sont établis. Les [quatre Workers en veille](paper-stop-autonomous-cron-2026-12-30.md) ne sont pas des signataires.

## Décision à prendre en premier

Désigner un responsable du lancement (`APPROVAL`), un auditeur indépendant de la publication (`AUDITOR`) et un responsable d’astreinte pouvant arrêter le pilote sans le concours de l’opérateur (`STOP`). Confirmer leur disponibilité à l’heure de la remise. Un rôle humain peut utiliser un outil de signature, mais pas déléguer sa décision à un Worker. Si l’un des trois manque, ne pas fabriquer de remplaçant. Ce découpage est une proposition d’organisation, pas une nouvelle règle du [modèle EARLY](../../models/paper-stop-autonomous-early.md).

Pour les services, exiger un responsable d’exploitation identifié, une identité distincte par rôle, une seule clé accessible par signataire, un accès limité aux preuves qu’il doit contrôler et un historique des validations. Les déployer hors des deux Workers du pilote. Un administrateur pouvant remplacer tous les vérificateurs ou lire toutes les clés pourrait fabriquer l’ensemble des preuves. Séparer les droits de déploiement, de consultation des justificatifs et de gestion des clés. Placer l’observation sous une administration distincte de celle de la publication, au besoin dans un autre compte Cloudflare. Sans séparation démontrée, ne pas déclarer l’indépendance acquise.

## Répartition proposée

| Rôle | Détenteur proposé | Contrôle obligatoire avant signature |
|---|---|---|
| `AUDITOR` | Auditeur humain indépendant | Qualification V7 des deux versions définitives, image et profil, deux exports par objet, recalcul, arrêt, alarmes et retrait du Cron. La preuve du banc V6 ne suffit pas. |
| `COMMAND` | Service de validation du dossier | Identité, défi, manifeste, empreintes et six reçus de la même commande. Refuser toute divergence avec le dossier revu. |
| `REMOTE` | Service de relecture de la preuve historique | Retrouver la preuve distante attendue et vérifier son résultat et son empreinte, sans la confondre avec V7. |
| `CALENDAR` | Service de contrôle des réservations | Recalculer le créneau avec toutes les réservations, vérifier embargo, archives et maintien du 31 janvier. |
| `PILOT` | Service de contrôle des sessions | Vérifier le registre des sessions, l’absence de lancement concurrent et le statut `UNVERIFIED` de cette première journée. |
| `ARTIFACT` | Service de comparaison des versions | Relire version, image, schéma et empreinte du code effectivement servi. |
| `NUMERIC_PARITY` | Service de comparaison numérique | Comparer les résultats sur cible à la référence et vérifier l’empreinte de l’oracle. |
| `WATCH` | Service de vérification de la supervision | Vérifier indépendance et essai d’alerte sur cible. Le superviseur ne signe pas sa propre preuve. |
| `STOP` | Responsable humain d’astreinte | Constater l’arrêt durable et indépendant sur cible et vérifier la disponibilité du veto jusqu’à la fin du bail. La signature n’est pas le veto. |
| `BUDGET` | Service de contrôle des coûts et du réseau | Vérifier plafond, coût, durée, trafic concurrent et [transport partagé](../../models/paper-stop-autonomous-network-budget.ts) sans supposer d’IP exclusive. |
| `APPROVAL` | Responsable humain du lancement | Approuver explicitement le créneau, l’exclusivité, le coût et l’exception de calendrier pour la commande exacte. Un accord de développement ne convient pas. |
| `OBSERVER` | Service d’observation indépendant | Relever à nouveau versions, disponibilité, canal privé, calendrier, six empreintes de preuves et budget observé pour le défi courant, sans reprendre les seuls verdicts des émetteurs. |

**Avant la compilation.** Chaque détenteur fournit par canal authentifié le rôle, l’identifiant d’émetteur et la clé publique Ed25519. Confirmer l’association et la possession de la clé avec le détenteur, hors du pilote. Inscrire uniquement `issuer` et `key` par rôle dans une copie privée du [gabarit public](../../apps/agent/test/stop-autonomous/early-trust-template.json). Tenir les contacts, habilitations, dates de vérification et procédures de révocation dans un registre séparé. Un vérificateur indépendant reconstitue la liste depuis les confirmations d’origine et communique l’empreinte canonique par un second canal. Suivre la [procédure hors ligne](paper-stop-autonomous-supervision-2026-12-29.md#à-fournir-avant-la-compilation-dexploitation). `MATCH` reste `NOT_AUTHORIZED`. Une substitution de clé invalide l’identité de la cible : suspendre le départ et refaire l’inventaire, la compilation et la qualification.

## Droits à démontrer, non attribués

Aucune clé privée dans le dépôt, le chat, les journaux, les deux Workers du pilote ou R2. Pour les services, une solution de conservation propre à chaque signataire reste à valider avec ses administrateurs. Un coffre de secrets commun accessible à l’opérateur ne garantit pas la séparation. Les vérificateurs n’ont pas besoin d’un droit général de publication, de modification des Cron ou d’écriture R2.

| Flux de la [boîte privée](../../apps/agent/test/stop-autonomous/early-mailbox.mjs) | Droit envisagé pour la paire exacte de versions |
|---|---|
| `QUALIFIED` | Remise unique du rapport signé de l’auditeur, avant le réveil ; contrôle en lecture. |
| `CHALLENGE` | Écriture conditionnelle unique du contrôle pour le défi du propriétaire. Lecture par le coordinateur de remise, qui le transmet aux vérificateurs. |
| `ARM` | Coordinateur sans clé de signature : déposer une seule réponse complète après toutes les vérifications. Aucune capacité à approuver les pièces. |
| `STOP` | Voie indépendante réservée au veto, utilisable même si le coordinateur est indisponible. Présence suffisante ; ni suppression, ni écriture de commande. |

Le [contrôle](../../apps/agent/test/stop-autonomous/early-control/cloudflare.config.ts) possède une liaison au compartiment entier dans le profil cible. Les restrictions du code ne valent pas une politique d’accès par objet. Le schéma local de `cf` 1.1.0 (`cf schema r2 temporary-credentials create`, **consultation du schéma uniquement**) expose `bucket`, `objects`, `actions` et `ttl-seconds`. Étudier cette option pour les intervenants externes, sans distribuer de droit parent. Elle ne limite pas la liaison native du contrôle et ne garantit pas à elle seule une écriture unique. Avant tout usage réel, vérifier les droits effectifs sur un environnement isolé : autorisations attendues, refus des autres clés et versions, de la liste globale, de l’écrasement et de la suppression, expiration et disponibilité de STOP. Si la séparation requise n’est pas démontrable, revoir l’architecture avant V7.

## Ordre et délais de remise

1. **Avant V7** : authentifier les douze associations, vérifier les droits, répéter la remise avec données fictives et démontrer le repli. V7 exige un accord distinct sur les octets définitifs. Après fermeture et double audit, `AUDITOR` signe une [attestation de qualification](../../apps/agent/test/stop-autonomous/early-authority-proof.mjs). Le [planificateur](../../models/paper-stop-autonomous-early.ts) déduit le départ S de la première qualification et des réservations. Pas de date choisie à la main.
2. **Après accord du créneau seulement** : le [superviseur](../../apps/agent/test/stop-autonomous/early-supervisor.mjs) attend un réveil à S − 30 min (23:30 UTC). `QUALIFIED` doit déjà être disponible. Le propriétaire vérifie la qualification puis émet un seul défi durable. Aucun dossier de test ou préparé avant ce défi ne convient.
3. **Après le défi** : les six rôles `ARTIFACT` à `APPROVAL` fournissent chacun leur preuve et leur reçu. Vérification postérieure ou égale à l’émission du défi, validité au moins jusqu’à S + 24 h 15 min. Les dix signataires de `COMMAND` à `APPROVAL` vérifient puis signent **la même commande canonique entière**, reçus inclus. `OBSERVER` signe son observation distincte. Un changement du manifeste impose de reconstruire les pièces concernées ; ne jamais corriger une commande déjà déposée. [Contrats et domaines de signature](paper-stop-autonomous-standby-2026-12-29.md#i1--ce-qui-doit-venir-des-émetteurs).
4. **Strictement après S − 5 min et avant S** : le contrôle cherche `ARM`. L’échéance initiale de veille doit rester future jusqu’à la fin de l’[admission durable](../../apps/agent/test/stop-autonomous/early-admission.mjs) et ne peut pas dépasser `observedAt + 300 000 ms`. Il ne s’agit pas de 30 minutes disponibles pour signer une observation. Chronométrer la collecte des justificatifs, la décision humaine, les signatures, la remise et la synchronisation avec marge. Échec, conflit ou expiration : pas de départ forcé ni de remplacement du message.

**Suite du 30 décembre :** [répétition locale des douze rôles](paper-stop-autonomous-handoff-2026-12-30.md) réalisée avec délais injectés et terminal automatisé. Les temps de décision des responsables réels restent à mesurer. Les tests de [confiance](../../apps/agent/test/stop-autonomous/early-trust.test.mjs), [autorité](../../apps/agent/test/stop-autonomous/early-authority.test.mjs), [boîte](../../apps/agent/test/stop-autonomous/early-mailbox.test.mjs) et [paire locale](../../apps/agent/test/stop-autonomous/early-pair.test.mjs) ne prouvent ni l’indépendance des futurs administrateurs ni la disponibilité des personnes. Aucun accord d’implémentation ou d’exploitation déduit de cette proposition.
