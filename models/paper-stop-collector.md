# P2.1i — Collecteur local, deux publications C et surveillance concurrente

Statut : normatif (2026-12-23), sous réserve de validation humaine. Aucun armement continu.

## Constat

[Le pilote](paper-stop-pilot.md) n’avait qu’une publication. [Le journal](paper-stop-autonomy.md) connaissait le plan à l’avance. [Le diagnostic](paper-stop-publication.md) révèle 34 départs trop précoces, dont deux prix différents. Le collecteur doit choisir au départ sans connaître les futures positions.

## Résolution pure et effets

`resolvePaperStopCollector(state,event) → state`, `paperStopCollectorMachine` XState v5. Une session locale neuve, horloge UTC injectée non décroissante. Node 22, quatre produits et stratégie C inchangés. Aucun plan de lectures fourni, aucune publication issue des témoins historiques.

- `idle + START → running` : figer une clôture T de 5 min UTC. Essai public facultatif uniquement sur option `--public-once` après autorisation, le 23 décembre 2026 UTC, départ T+60..120 s, fin avant minuit. Hors fenêtre, arguments ambigus ou fichier existant : refus avant réseau. Mode injecté sans réseau par défaut.
- `RESERVE_CANDLE → RESULT_CANDLE` : quatre produits distincts par lot, une seule réservation chacun. À T, 212 bougies closes par produit, validation et douze pas comme P2.0v ; à T+360 s (tolérance de départ 500 ms), deux bougies par produit, connecteur strict puis un pas incrémental sur le livre précédent. Délais bougies 30 s maximum. Calcul Tau/C isolé du minuteur L2. Après quatre réceptions valides et calcul confirmé uniquement, `PUBLISH` atomique des quatre protections ou absences et empreinte du livre, révisions 12 puis 13, heure effective, sous 45 s depuis le démarrage puis avant T+410 s. Grille invalide, donnée absente, révision incohérente ou échéance dépassée : arrêt sans publication de secours.
- Douze créneaux UTC de T+350 à T+405 s inclus par pas de 5 s. Fenêtre de surveillance volontairement partielle, aucun rattrapage des minutes précédentes. À chaque départ, sélectionner exclusivement la dernière publication durable ; traiter d’abord toute publication déjà disponible. Pendant le calcul, conserver la précédente. `RESERVE_L2` lie produit, créneau et révision avant effet. Une seule lecture pour FAST_5 et FAST_15 (multiple UTC 15 s), uniquement si protégé et cadence utile. Aucun envoi à plat ni après les deux premiers contacts de la position. Reporter les contacts sur renouvellement de même identité, jamais sur une nouvelle entrée. Départ dans les 500 ms, sinon `MISS` sans envoi. Revérifier au dernier instant après écriture, ne jamais réémettre.
- `BOOK | UNAVAILABLE` : trame validée selon P2.0s, fraîche, chronologique, au plus tard créneau +2 s. Réponse traitée après changement de révision, même à égalité avec publication, périmée ou absente : écarter sans réattribution. Décrire couverture, premiers contacts observés par cadence et trous, pas de performance. `END → ended` à T+410 s après deux publications et résolution des tentatives. `STOP`, HTTP 429, coupure avec réservation incertaine → `halted`, erreur de séquence ou horloge → `failed`. Veto stables jusqu’à `RESET` hors session, aucune relance du pilote public.
- Journal SQLite distinct, séquence et empreintes chaînées, transaction avant chaque appel, contrôle de concurrence. Relecture vérifiée sans effets ; tester la reprise locale entre observations et le refus après perte. Ne pas restaurer une tâche publique interrompue. Sur arrêt, aucune nouvelle requête, annuler les effets encore en cours ; conserver les réservations non résolues. Rapport borné sans données privées ni corps HTTP.

## Invariants

1. Un seul essai public si autorisé, même à plat ou sur erreur. Maximum 8 requêtes bougies et 48 L2, aucune répétition. Seulement POST anonymes `candleSnapshot` et `l2Book` vers `https://api.hyperliquid.xyz/info`, sans redirection, identifiant ni secret, 256 Kio par réponse. Aucun envoi de l’état C. Pas de sonde de remplacement à plat.
2. Aucune modification du moteur, des agents actifs, des calendriers réservés ou des protocoles historiques. Aucun ordre, déploiement, service permanent, programmation, PnL ni preuve d’aptitude à 24 h. Le dernier arrêt censure les observations, sans liquidation.
3. Le calendrier historique n’est pas un oracle en ligne. L’état publié et la réservation sont ordonnés localement. Un calcul en attente ne doit ni bloquer l’horloge ni modifier le stop d’une tentative déjà envoyée.

## Vérification requise

- V1 — parité acteur/cœur, fenêtres, grilles, unicité et plafonds, publication, partage, renouvellement, révocation, réponse en vol et bornes temporelles.
- V2 — collecte locale injectée, à plat et protégée, calcul concurrent, écriture avant appel, reprise et perte, altération, STOP, 429 et aucune relance. Contrôle du chemin moteur sur données synthétiques.
- V3 — si autorisé, un essai public unique après les contrôles locaux ; rapprocher tentatives, horodatages et révisions par relecture indépendante, y compris si refus ou absence de position. Rapport et limites.
