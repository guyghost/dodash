# Revue — Protection SOL pendant une requête C sur Cloudflare (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain. Essai distant soumis à autorisation expresse.

- Le [protocole](paper-stop-interlock-cloud.md) réutilise les deux machines existantes. Seul le diagnostic de concurrence s’ajoute ; les effets SQLite, minuterie et HTTP restent dans le Worker du banc.
- Invariant 1 : mesurer les en-têtes dès résolution de la requête, pas après décodage ou synchronisation. Une réponse rapide ne doit pas devenir un succès par attente artificielle. Le temps observable du Worker ne prouve pas l’activité CPU exacte du conteneur.
- La révision 13 est déjà à plat. La sortie unique rattachée à 12 et l’absence de publication 13 dans la projection clôturée distinguent la protection du simple résultat de C. Le test local de résultat actif tardif reste nécessaire.
- Invariants 2–3 : objet neuf, image épinglée, capacité inchangée, contrôle des témoins, extinction obligatoire. L’essai utilise le temps de calcul Cloudflare existant, sans nouveau service. Aucune affirmation de surveillance pendant une panne du Durable Object, de règlement comptable ou de rentabilité.
