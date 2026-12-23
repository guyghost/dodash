# Revue — Collecteur local, deux publications C et surveillance concurrente (2026-12-23)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine ; essai réseau distinct et optionnel.

- La décision au départ dépend seulement des publications confirmées. La projection P2.1h sur journée complète ne doit pas servir de source future. L’ancienne protection est une information disponible, pas une preuve de détention.
- Le cœur valide les transitions ; l’acteur orchestre. Calcul hors de la boucle du collecteur, journal avant transport, veto durables. Un résultat ayant traversé une publication ne migre pas vers la suivante.
- Deux lots suffisent pour confronter la relève aux délais réels sans lancer de journée autonome. Une fenêtre à plat valide l’abstention mais pas la surveillance réelle. Ne pas relancer pour sélectionner un cas favorable.
- Autorisation réseau limitée à cette date, à une exécution supervisée et à 56 requêtes maximum. Pas de réutilisation de la permission P2.1d. La supervision distante, le budget IP partagé et la validation financière restent hors périmètre.
