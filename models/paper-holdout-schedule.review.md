# Revue — Capture locale des deux fenêtres de janvier (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [modèle](paper-holdout-schedule.md). Installation du LaunchAgent non comprise.

- **Décision.** Les grilles exportées sont les seules horloges de référence des études. Les 16 heures limitent les tentatives, pas la recevabilité d’une preuve manuelle. La seconde étude doit fonctionner même si la première est expirée ou en erreur.
- **Effets.** L’ordonnanceur déclenche un processus court, sans secret. Le [collecteur commun](../packages/backtest/scripts/holdout-archive.ts) vérifie les quatre réponses avant création et écrit le manifeste en dernier. Réutiliser cette frontière pour distinguer les échecs transitoires de source des erreurs de stockage. Ne pas déduire la cause du seul message `INPUT`, utilisé à plusieurs endroits. La relecture par le chargeur est nécessaire même après une sortie réussie.
- **Concurrence.** Le verrou protège le contrôle local ; la création exclusive reste indispensable face aux commandes manuelles. Un dossier seul ne prouve pas une capture. Une interruption avec verrou restant peut exiger une intervention. Aucun effacement automatique.
- **Limites.** Le Mac doit être disponible, avec session utilisateur ouverte, environnement prêt et réseau accessible. Le réveil suivant peut rattraper un retard, pas un arrêt de 16 heures. Prévoir une vérification manuelle au début de chaque fenêtre. La CI existante ne planifie rien ; ne pas y ajouter une tâche nécessitant publication du dépôt ou stockage distant.
- **Non-régression.** Les fichiers et statuts des deux études restent distincts. Ni le comparateur ni les agents ne sont invoqués. Les tests avec transport substitué ne doivent jamais cibler les emplacements opérationnels, notamment pour P1.1b qui ne porte pas de marqueur de simulation.

## Revue de l’amendement du 2026-12-19 — extension expérimentale

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve d’accord humain. Voir la [revue dédiée](paper-holdout-cloud.review.md).
