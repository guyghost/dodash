# P2.1k2 — Livraison du portefeuille avant arrêt du conteneur

23 décembre 2026 · [Modèle](../../models/paper-stop-restore.md) · [Revue](../../models/paper-stop-restore.review.md) · [Premier essai](paper-stop-restore-2026-12-23.md)

**Sauvegarde distante confirmée, reprise vérifiée en local à partir de cette sauvegarde.** Le second démarrage Cloudflare a échoué avant envoi du portefeuille. [Preuves et chronologie](evidence-paper-stop-restore-retry-2026-12-23.json).

## Changement testé

La fin de l’écriture HTTP côté Node ne signifie pas que le Worker a reçu la réponse. Le serveur à usage unique reste désormais en vie jusqu’à sa destruction par le contrôleur ou son échéance de 285 secondes. Un nouveau POST de calcul reçoit HTTP 409. Après réception, le Worker contrôle le flux (2 Mio maximum), le JSON, la taille et l’empreinte de l’instantané, puis la preuve du moteur. Il doit synchroniser SQLite avant l’arrêt normal. En échec, il tente l’arrêt et garde la première phase fautive. Les traces ne contiennent ni instantané ni texte d’exception.

La stratégie C, les bougies synthétiques, les empreintes des livres et les décisions de la machine sont inchangées. Ce protocole ne modifie pas les portefeuilles actifs et ne mesure aucune performance financière.

## Vérifications locales

- **V5** — `restore-server.test.mjs` : réception complète, refus pendant et après le calcul, arrêt contrôlé, échéance absolue. Deux conteneurs Docker Linux amd64 sans réseau externe ni volume partagé ont exécuté le serveur réel. Pour chacun, un client de boucle locale a lu la réponse, vérifié sa taille et le refus HTTP 409 avant de terminer le processus. Les instantanés de 196 039 puis 195 821 octets sont identiques aux témoins natifs, avec douze pas puis un seul.
- **V6** — `restore-worker.test.mjs` : erreurs de transport, statut HTTP, moteur, taille, flux incomplet, UTF-8/JSON, enveloppe, empreinte, preuve, transaction, synchronisation et arrêt. Test de la borne exacte de 2 Mio et de la conservation de la première panne si le nettoyage échoue. Les réponses Docker du banc antérieur injectées dans un Durable Object SQLite local sous workerd ont également produit MATCH, avec admission et transport simulés.

## V7 — Essai privé et export indépendant

Version 3 de l’application à 100 %, plafond d’une instance. Publication du Cron 1 337,447 secondes avant la minute de 19:04 UTC. La première réponse HTTP 200 a livré 234 095 octets, dont 196 039 pour l’instantané. Temps de calcul interne : 59,214 s. Le premier processus a été arrêté après synchronisation. Cette réussite n’établit pas à elle seule la cause de l’échec précédent.

| UTC | Journal de l’objet P2.1k-v2 | Révision publiée |
|---|---|---:|
| 19:04:36,721 | RESERVE_12 | 0 |
| 19:05:38,537 | SAVE_12 | 12 |
| 19:05:39,147 | STOPPED_12 | 12 |
| 19:05:39,163 | RESERVE_13 | 12 |
| 19:05:40,198 | FAIL | 12 |

La lecture durable conserve SOL LONG pendant la deuxième réservation. La deuxième demande de démarrage suit STOPPED_12 de **31 ms**. Cloudflare indique qu’aucune instance ne peut être fournie à cet objet ; le marqueur FAULT désigne START. Aucun POST de révision 13. Ce refus est établi ; une indisponibilité transitoire après destruction est plausible, sans preuve de sa durée ni de sa cause exacte. Aucun renvoi ni RESET.

Le premier export immédiat était vide. Deux exports ultérieurs sont identiques, intégrité SQLite valide. La seule ligne de `checkpoint` est identique octet pour octet au témoin natif 12. Le passage de ces octets sans saut de ligne à `probe.mjs --13` dans un **nouveau processus local** Node 22.23.3 a reproduit la révision 13 à plat et les 195 821 octets attendus en un seul pas (1,501 s). Ce contrôle hors ligne n’a pas modifié le journal distant. Les exports des deux objets antérieurs sont inchangés.

Fermeture à 19:06:09 UTC : zéro cible, seule liaison PROBE, aucun domaine ni URL publique. Trois instances répertoriées inactives, zéro active, 41 autres Workers inchangés. Aucun accès au marché. Prochain essai proposé : dissocier arrêt et reprise par un réveil différé borné, relire la sauvegarde avant réservation, sans réémettre une tentative incertaine ni augmenter la capacité. Aucun créneau programmé.
