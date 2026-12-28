# Revue — Validation indépendante du filtre SHORT et du suivi ATR (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-abc-holdout.md) et des [paramètres figés](paper-abc-holdout.json). Aucun lancement.

- **Séparation.** L’échauffement commence 7 h 20 après la dernière clôture de P1.1b. Même fournisseur, mais aucun partage de bougies, d’archive ou de résultat. Le collecteur existant est lié à `BREAKOUT_HOLDOUT` et au manifeste `P1.1b` : changer son chemin de sortie ne change pas sa fenêtre. Prévoir des points d’entrée dédiés et partager seulement les contrôles génériques. Rejouer les tests P1.1b inchangés.
- **Décision.** B−A mesure le filtre, C−B l’apport du suivi. L’ordre hiérarchique évite de sélectionner C seul après observation. Le risque de chaque candidat est plafonné par A, pas par B ; publier les deux comparaisons. Seuils hérités de P1.1b, sans optimisation. Une confirmation sur 16 jours ne démontre ni significativité ni robustesse sur tous les régimes.
- **Fidélité.** Les empreintes des configurations proviennent des études historiques. Fixer aussi les sources lors du rejeu, comparer B aux deux témoins et vérifier la configuration effective dans les deux moteurs. Des trajectoires identiques sont possibles sans signal éligible ; les empreintes de configuration doivent néanmoins différer. La comparaison historique exige une fin à plat ; utiliser la [comptabilité prospective](../apps/agent/scripts/breakout-stats.mjs) et tester les fins ouvertes, y compris les doubles règlements.
- **Effets.** Une seule capture manuelle publique après clôture, aucune tâche planifiée. Le calcul du verdict reste pur. Les trois replays peuvent être séquentiels sur une grille synchronisée ; ils ne sont pas trois agents en fonctionnement continu. Le banc utilise des substitutions Vitest pour B et C. Le manifeste ne doit pas être transmis à un endpoint de démarrage : P1.7 exige un modèle séparé d’isolation des campagnes, de persistance et d’arrêt, puis une autorisation explicite.
- **Limite opérationnelle.** Les 192 bougies de marge ne garantissent pas la capture. En cas de trou, ne pas décaler la grille ou compléter avec une autre source. Le mode de répétition technique ne doit jamais produire un rapport prospectif recevable.

## Revue de l’amendement du 2026-12-19 — P1.6a

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve d’accord humain. La [revue de planification](paper-holdout-schedule.review.md) limite l’exception à la capture après clôture et à la vérification de son intégrité. Conserver les commandes manuelles et leurs tests. Ni la comparaison ni le lancement d’une campagne ne deviennent automatiques.

## Revue de l’amendement du 2026-12-28 — P2.1z10

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine de la [journée anticipée](paper-stop-autonomous-early.review.md). La période P1.6 et son historique restent entièrement exclus. Le refus du 4 janvier protège aussi la collecte antérieure. Les verdicts et les trois configurations ne consomment aucune donnée du pilote.
