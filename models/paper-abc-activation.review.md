# Revue — Préparer et contrôler le démarrage privé A/B/C (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle](paper-abc-activation.md), sous réserve de validation humaine. Activation C3 refusée en l’état.

- Pureté : la machine orchestre les effets privés. Le résolveur décide avec une horloge injectée ; aucun objet JSON fourni par l’opérateur ne peut s’autoproclamer preuve vérifiée. Réutiliser P1.9 pour les six contrôles sans lui ajouter de capacité d’armement.
- Risque principal : `ready` peut être obsolète. Revalider les identités et les échéances jusqu’à la transaction, pas seulement lors de l’affichage. La preuve d’approbation et l’ordre privé de démarrage sont distincts. Un arrêt durable doit être visible même avant la création des livres.
- Intégrité : un accusé perdu ne justifie jamais une seconde initialisation. Ne pas substituer un nouveau contrôle vide à une lecture impossible. Conserver les marqueurs après RESET.
- Économie : les deux lectures publiques à plat ne vérifient pas le report d’une position. Confronter le journal local restauré au pas incrémental, y compris les coûts et les positions non dénouées. Aucune optimisation sur les résultats de janvier.
- Limite : la simulation locale ne valide pas le service privé d’attestation, le budget de la cible ni la parité du Worker. Une procédure de déploiement et une autorisation liée au binaire final restent nécessaires. Aucun nouveau banc distant dans ce périmètre.
