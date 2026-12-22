# Revue — Synchronisation de la lecture avec la protection publiée (2026-12-22)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du protocole.

- La décision porte sur un départ non effectué, pas sur la réattribution d’une réponse. Le modèle connaît l’heure de publication effective à l’arbitrage ; aucun prix ou règlement futur ne pilote le choix.
- Seule une position identique et encore protégée peut conserver le créneau. Une révocation annule le départ et reste visible. Une tentative envoyée reste facturée même si la réponse devient inutilisable.
- Le chemin versionné garde la journée et ses exclusions reproductibles. Ne pas modifier le Worker, le pilote public, la stratégie ou les seuils historiques. Les deux cadences restent synchronisées, sans seconde demande.
- L’horloge de départ est synthétique et fixe. Le passage à des départs variables, les réservations réseau durables, la veille, le STOP et l’activation autonome restent hors périmètre. Aucun bénéfice financier attendu n’est un critère d’acceptation.
