# Revue — Relais du stop publié et durée du pas C (2026-12-22)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine.

- [Modèle](paper-stop-continuity.md) : la publication effective, et non la clôture théorique, fait foi. Un relais borné évite une prolongation indéfinie. La trame partagée et l’annulation empêchent réattribution et double lecture. Les données manquantes restent explicites.
- Le cœur décide ; l’acteur orchestre ; la coquille lit uniquement des trames locales. Conserver P2.0r, P2.0t et P2.0v avec leurs durées respectives. Un contact durant le délai de publication est un diagnostic, pas la preuve d’une liquidation possible.
- Mesurer le chemin existant plutôt qu’introduire un second moteur. Ne pas confondre calcul incrémental et coût complet réseau + calcul. Les temps locaux ne démontrent ni disponibilité concurrente ni respect d’une échéance sur une autre cible.
- Aucune collecte ou campagne autorisée par cette revue. Les verrous antérieurs restent en place.
