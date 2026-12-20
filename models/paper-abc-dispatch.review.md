# Revue — Préparer les réveils et la consultation privée du pilote de janvier (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle](paper-abc-dispatch.md), sous réserve de validation humaine.

- Le curseur durable et non l’horloge du marché détermine le lot. Étendre la machine existante évite deux autorités d’écriture. L’annulation seule ne garantit pas l’arrêt : il faut également ignorer les résultats tardifs et conserver le veto SQLite.
- Le transport est partagé, pas la sélection des clôtures. Un transport injecté et une horloge simulée permettent de prouver le comportement sans lire les études réservées. Ne jamais câbler la simulation au réseau par défaut.
- Une base explicitement créée par l’opérateur rend les rapports reproductibles. Ne jamais ouvrir une base absente ou étrangère en écriture pour lire un résultat. L’identité locale doit rester visible dans les sorties.
- Le diagnostic présente les contraintes et les preuves manquantes, sans produire d’attestation. Le coût réel, la fréquence des nouvelles tentatives, l’identité de l’artefact et la parité exacte restent à valider sur la cible avant toute décision de service. Pas de nouveau test d’endurance Cloudflare.
