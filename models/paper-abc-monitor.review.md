# Revue — Alertes interactives du comparateur synthétique (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle P1.7e](paper-abc-monitor.md) sous réserve de validation humaine. Périmètre : navigateur de la démo uniquement.

- **Pureté.** L’horloge simulée et les preuves bornées rendent les seuils reproductibles. Le seuil de cinq minutes est informatif ; quinze minutes reprend la politique P1.7c. Aucune décision d’arrêt ni de réarmement transférée au navigateur.
- **Cohérence.** `RESTORE_SYNC` exige des clôtures prouvées. La démo peut observer un retard critique sans preuve d’arrêt, mais ne peut jamais transformer un état durable `halted` en reprise normale. Une simulation recommencée porte une nouvelle identité. La désynchronisation bloque les chiffres, pas le diagnostic.
- **Effets.** L’historique local et les annonces accessibles rendent l’escalade visible sans répétition à chaque rendu. Les contrôles synthétiques n’envoient ni formulaire ni commande. Aucun service permanent ni permission de notification.
- **Risque résiduel.** Page fermée, aucune détection. Cette démonstration ne couvre pas le besoin de surveillance indépendante de C3, ni les collectes de janvier. Toute intégration d’un déclencheur, d’un stockage distant ou d’un canal externe exige un nouveau modèle et une autorisation.
