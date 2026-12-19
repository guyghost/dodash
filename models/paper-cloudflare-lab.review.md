# Revue — Vérification Cloudflare de P1.6a et P1.7a (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [banc](paper-cloudflare-lab.md). Déploiement de test distinct soumis à accord humain.

- L’authentification du compte Cloudflare a été vérifiée, le nom dédié était libre au contrôle initial. Vérifier de nouveau avant publication. Ni `-m paper`, ni production, ni workflow CI standard. Une version de l’application de test suffit aux deux scénarios ; aucun besoin de modifier les services existants.
- L’unique accès de test est authentifié et temporaire, sans endpoint métier. Ne jamais transmettre de clé au modèle, au journal ou au dépôt. Le refus doit précéder les effets et les versions de prévisualisation sont désactivées. En cas de problème, désactiver la route du seul banc ; ne pas supprimer ou migrer le stockage des autres applications.
- Les écritures SQLite concernent uniquement des fixtures dans un espace dédié. Le test vérifie workerd et ses transactions réelles, pas le système de fichiers du Mac, le réseau de marché ou les rendements. Le succès du test ne déclenche aucune transition d’exploitation.
