# P2.0y — Surveillance concurrente du moteur C

Statut : normatif (2026-12-22). Essai local borné, sans réseau.

## Constat

Le [relais](paper-stop-continuity.md) préserve le stop entre deux publications sur horloge simulée. Le [pas incrémental](../docs/analysis/paper-stop-continuity-2026-12-22.md) médian de 1,386 s ne prouve pas que la boucle d’observation se réveille à temps. Vérifier cette indépendance avec une horloge monotone réelle.

## Résolution pure et effets

`resolvePaperStopConcurrency(trace)` → bilan `PASS | DEGRADED | INVALID_TRACE` et compteurs par phase. Projection pure sans nouvelle machine métier : les deux relais XState P2.0w restent seuls responsables des contacts, de la révocation et de HALT. La coquille de test coordonne seulement les minuteries et un Worker Node éphémère.

- `START` : deux positions synthétiques LONG sur deux produits distincts, même grille et publications. Première publication 1 ms avant la frontière UTC fictive ; premier créneau à la frontière. Temps écoulé réel mesuré avec `performance.now()` sur origine partagée entre threads, pas de compression. Aucune donnée du marché. Le thread principal suit les créneaux absolus 0, 5, …, 85 s, avec sous-échantillon à 15 s ; au plus une trame synthétique par produit et créneau. Départ après 500 ms de retard → `MISS` sans rattrapage. Pas de rattrapage silencieux ni lecture avant échéance. Enregistrer les retards réels, le nombre de trames et les compteurs des acteurs. Pas de latence réseau artificiellement attribuée à la machine.
- `WORK` : après le premier créneau, un unique `node:worker_threads` exécute en série trois blocages synchrones de 5, 10 puis 30 s (`Atomics.wait` sans boucle active), et le vrai `runShadowBook(shadowBookFixture())` sur 12 pas. Les blocages isolent le risque de boucle occupée et ne simulent pas une saturation CPU ; le vrai calcul mesure le chevauchement sous charge C. Retour minimal : dates de début/fin des quatre phases, identité des quatre produits et confirmation de la position SOL protégée de la fixture. Cette charge est indépendante des deux positions de test. Aucune décision financière dérivée de ses résultats.
- À +90 s, `PUBLISH` de la révision suivante avec l’heure effective : relever un stop au-dessus du bid constant et révoquer l’autre position. Au premier créneau éligible de chaque cadence, confirmer le contact sur le nouveau stop uniquement ; aucune lecture sur la position révoquée. Si la publication est tardive, ne pas antidater le stop. Limite +120 s exclusive ; si le moteur tarde, conserver les compteurs et signaler le retard. `HALT`, annulation des minuteries et terminaison du Worker dans tous les cas, même sur erreur ou interruption. Erreurs à codes fermés, sortie sans succès en cas d’échec. Aucune reprise automatique.

## Invariants

1. `PASS` seulement si les 18 créneaux par produit et 6 par cadence lente avant relais sont servis, aucun trou ni doublon, démarrages dans les 500 ms, phases cohérentes et achevées avant +90 s, au moins une lecture effective pendant chacune des quatre phases, remplacement et révocation confirmés, arrêt propre. `DEGRADED` si retard, trou, phase non couverte ou objectif non atteint. Rejeter les traces impossibles, désordonnées, incohérentes ou non finies. Rapporter séparément les recouvrements des phases, les retards et les observations après publication.
2. Garder les limites du relais et la commande publique intactes. Aucun ordre, secret, réseau, collecte, journal du pilote, modification de C, activation ou déploiement. Bench sur données entièrement synthétiques, aucune conclusion de rendement, de disponibilité longue durée ou de performance distante.

## Vérification requise

- V1 — traces nominales et invalides, bornes 500 ms, trous, recouvrement effectif et non seulement théorique, phase trop longue, garde de publication et d’arrêt.
- V2 — horloge et Worker injectés : dérive, lecture partagée, pas de rattrapage, remplacement, révocation, incident, arrêt, timeout et nettoyage. Non-régression du relais.
- V3 — essai local en temps réel, rapport JSON, vérification indépendante des horaires et compteurs, limites et régression globale. Une campagne reste une décision ultérieure.
