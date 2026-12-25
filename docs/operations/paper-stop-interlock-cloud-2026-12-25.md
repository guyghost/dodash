# P2.1m — Protection SOL pendant la reprise de C sur Cloudflare

25 décembre 2026 · [Modèle](../../models/paper-stop-interlock-cloud.md) · [Revue](../../models/paper-stop-interlock-cloud.review.md) · [Témoin local](paper-stop-interlock-2026-12-25.md)

**V3 — MATCH pour la protection et pour la reprise.** La sortie simulée était synchronisée 5,089 s avant la réception des en-têtes HTTP. [Preuves détaillées](evidence-paper-stop-interlock-cloud-2026-12-25.json).

| Étape du 25 décembre (UTC) | Heure | Depuis le POST |
| --- | --- | ---: |
| Départ du calcul 13 | 19:57:54,359 | 0 ms |
| Traitement des deux carnets | 19:57:54,609 | 250 ms |
| Synchronisation SQLite confirmée | 19:57:54,621 | 262 ms |
| Réception des en-têtes | 19:57:59,710 | 5 351 ms |
| Second arrêt confirmé | 19:58:00,035 | 5 676 ms |

Le réveil est arrivé 47 ms après l’échéance. Deux processus différents ont produit les deux instantanés attendus, identiques aux références natives octet pour octet. La durée interne du pas incrémental était de 5,282 s.

Deux exports SQLite identiques, contrôle d’intégrité réussi. Le rejeu par les modèles valide les six transitions de C et les sept transitions des projections. Comparaison indépendante Python avec la base locale P2.1l : événements, états et sortie identiques. `crossing` reste clôturée à la troisième transition (5,183766069736804 SOL à 165 USD, stop 165,1895926307038 USD). Seul `control` publie le résultat 13, à plat sans sortie simulée. Les quatre bases historiques sont inchangées.

La première commande de retrait a échoué sur une erreur réseau après la fin de l’essai. La minute d’admission était expirée. Après vérification de la version encore publiée, seule la fermeture a été relancée. Déploiement dormant terminé à 20:28:19 UTC : aucun déclencheur, aucune URL, seule liaison `PROBE`, aucune instance active, en démarrage ou en attente de placement.

## Méthode

Le service privé reprend le protocole de [P2.1k3](paper-stop-restore-alarm-2026-12-24.md) sur un objet neuf. Même image, capacité limitée à une instance, aucun accès Internet du conteneur. Le Cron du 25 décembre à 19:54 UTC lance la révision 12. Après arrêt confirmé, l’alarme à +120 s demande un seul calcul incrémental vers 13. Le déploiement s’est terminé 1 349,756 s avant le créneau.

Le Durable Object mesure le départ du POST puis horodate les en-têtes dès la résolution de `fetch`, avant décodage. En parallèle, une minuterie de 250 ms commande deux carnets synthétiques pour la même position LONG SOL. Le meilleur bid vaut 165 USD pour `crossing`, 166 USD pour `control`, avec une profondeur de 10 SOL. Seule la première projection doit enregistrer une sortie. Les temps de marché simulés de la fixture ne servent jamais à établir le chevauchement mural.

## Vérification locale

- V1 — `models/paper-stop-interlock-cloud.test.ts` : isolation des dates, identité du réveil, transitions et quantités, altérations, horloges et égalité avec la synchronisation.
- V2 — `interlock-cloud.test.mjs` et `restore-worker.test.mjs` : HTTP rapide (`NO_OVERLAP`), lent (`MATCH`), réception pendant la synchronisation, rejet et annulation, panne de stockage, doublons, reprise et veto. Sous workerd local avec réponses Docker injectées, alarme de 120 s effective : traitement à +254 ms, synchronisation à +257 ms, en-têtes simulés à +1 203 ms. Les deux modes de déploiement ont été vérifiés à blanc.

## Limites

Un chevauchement signifie que la sortie était synchronisée avant que le Worker ne voie les en-têtes, pas qu’une instruction CPU précise s’exécutait au même instant. Le délai de 250 ms est injecté. Ce test ponctuel ne mesure ni une cadence permanente, ni le temps de détection sur marché. La projection simulée ne modifie pas le livre C, ne règle aucun solde ni frais et ne soumet aucun ordre.
