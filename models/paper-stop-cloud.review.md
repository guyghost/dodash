# Revue — Relais persistant des protections C (2026-12-22)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-stop-cloud.md).

- La séparation Node 22 / workerd évite d’utiliser des décisions divergentes. Elle ne résout pas la parité et ne transfère aucune preuve de campagne. La comparaison porte sur les mêmes événements de surveillance.
- Une borne distincte permet de vérifier la troisième transition sans autoriser un service autonome ni changer les deux fenêtres historiques. Conserver les contacts, les absences et les tentatives par position ; une réservation perdue ne vaut ni carnet ni autorisation de recommencer.
- Une transaction de réservation précède la lecture. Les résultats tardifs et la clôture à égalité ne peuvent jamais affecter une autre révision. La reprise doit réellement rouvrir le stockage, pas réutiliser un acteur en mémoire.
- Aucun accès aux deux portefeuilles, à la production, au marché ou aux collectes réservées. Une version privée dormante nécessite un accord distinct explicite et un manifeste vérifié. Aucun déploiement si le test workerd échoue ou si l’exposition publique ne peut être exclue.
