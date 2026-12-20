# Revue — Plafond d’ouverture après frais et glissement (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-risk-allocation.md).

- Le calcul pur part du plafond existant et ne peut que le conserver ou le réduire. Pas de réallocation d’après les performances historiques. Le pire des deux sens est conservateur et évite d’anticiper le résultat de MAX.
- L’hypothèse LIMIT au prix de décision doit être vérifiée ; les coûts de l’entrée ne sont comptés qu’une fois. Une marge d’un ATR est une sensibilité explicite, sans recherche de paramètre. Ni le plafond ni la marge ne modifient les prix exécutés ou la priorité des stops.
- Les positions simultanées sont corrélées ; la marge n’est pas une règle de diversification. Aucun changement de l’ordre de traitement des produits ni du plafond global. Ne pas confondre réduction de l’exposition et amélioration de la rentabilité.
