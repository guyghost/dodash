# Revue — Surveillance indépendante du pilote paper A/B/C (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [modèle](paper-abc-watch.md).

- Le temps, le manifeste et l’observation sont injectés. Le calcul réutilise le seuil critique du pilote, sans reprendre les horloges simulées ni assouplir la preuve de synchronisation.
- La machine orchestre lecture et journal indépendant. L’adaptateur de lecture ne doit exposer aucune capacité d’écriture, y compris initialisation de tables. Déduplication et identité de l’occurrence doivent survivre à la rotation des 100 derniers événements.
- Une lecture rétablie sans nouvelle clôture n’est pas une résolution. Conserver l’incident actif jusqu’au progrès ou à la fin cohérente. Aucune alerte n’autorise un changement de risque ou un arrêt automatique.
- Limites : le journal local ne garantit ni livraison externe ni surveillance de sa propre panne. Aucun nouveau test d’endurance de plateforme. La parité numérique du moteur reste distincte de la surveillance ; cette revue n’autorise ni déploiement ni démarrage de campagne.
