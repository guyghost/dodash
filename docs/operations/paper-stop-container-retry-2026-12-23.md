# P2.1j2 — Parité confirmée sur deux livres dans Cloudflare Containers

23 décembre 2026 · [Modèle](../../models/paper-stop-container.md) · [Revue](../../models/paper-stop-container.review.md) · [Preuve distante](evidence-paper-stop-container-retry-2026-12-23.json) · [Témoins locaux](evidence-paper-stop-container-2026-12-23.json)

**MATCH** sur le scénario synthétique P2.1j. Node 22.23.3 Linux x64 dans une instance standard-2, même image par empreinte. Les empreintes des livres et les positions sont identiques aux témoins natif et Docker : SOL LONG seule à la révision 12, puis quatre poches à plat à 13. Aucun marché, ordre ou portefeuille actif utilisé.

| Mesure | Durée |
|---|---:|
| Demande de démarrage → serveur prêt | 2,451 s |
| Calcul initial de C | 68,642 s |
| Calcul incrémental | 6,159 s |
| Réservation → fin, arrêt compris | 77,592 s |

Le calcul incrémental dépasse cinq secondes sur cet échantillon unique. Il ne faut pas bloquer la surveillance en attendant sa fin. Conserver la protection précédente jusqu’à publication, comme dans [P2.1h](../analysis/paper-stop-publication-2026-12-22.md). Le test ne mesure ni les délais de marché, ni une cadence soutenue, ni un gain financier.

## Contrôles et fermeture

- **V4** — `paper-stop-container.test.ts`, « V4 borne le tick et la réception » : horloges, configuration, bords, fractions. La publication s’est terminée à 14:35:25,474 UTC, 1 354,526 s avant 14:58. Cloudflare indique `scheduledTime` à 14:58:09, réception à 14:58:10,013. L’ancien garde aurait refusé cet événement. Cela ne démontre pas la cause du [premier essai](paper-stop-container-2026-12-23.md).
- **V5** — `worker.test.mjs`, « V5 traces a rejected tick », « logs a bounded failure on RPC loss », « refuses startup when the reservation flush crosses » et « flushes the reservation » : aucun RPC sur refus, traces ordonnées, perte et doublon. Le singleton reste consommé, sans RESET.
- **V6** — un seul enchaînement observé dans le flux direct : TICK, START_REQUESTED, READY, P2.1j. Rejouer `resolveContainerTick(String(target), trace[0].scheduledTime, trace[0].now)` et `resolvePaperStopContainer(trace[3].proof)` donne ADMIT et MATCH. Comparaison Python indépendante des révisions, positions et empreintes avec les deux témoins. Export SQLite privé en lecture seule : intégrité OK, ligne unique `probe.id=1`, contenu de `control` identique au résultat hors `event` et `stopped`. L’export brut n’est pas publié. Ce stockage prouve la conservation du verdict, pas la reprise du portefeuille complet.
- Instance inactive depuis 14:59:28 UTC. Déploiement dormant terminé à 15:00:16, aucune cible, seule liaison PROBE, aucune URL, aucun domaine, prévisualisations et workers.dev désactivés. Les deux filtres CLI d’instances renvoyaient la même ligne inactive : contrôle par inventaire non filtré et état de santé à 15:01 UTC, zéro active. Les 41 autres Workers ont conservé leurs dates de mise à jour.

Prochaine étape distincte : sauvegarder le livre complet et les réservations hors conteneur, interrompre puis reprendre sur données synthétiques, vérifier les empreintes et l’absence de double émission pendant la surveillance concurrente. Aucun déclencheur continu ni activation du 31 janvier.
