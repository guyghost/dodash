# Revue — Sortie partagée Cloudflare, paper C (2026-12-28)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**. Le [modèle](paper-stop-autonomous-shared.md) matérialise la recommandation demandée. La phase distante relève d’une décision distincte.

- **Compromis** : ne plus exiger la maîtrise du trafic tiers uniquement pour le profil partagé explicitement signé. En cas de saturation on perd la continuité de la simulation, jamais le journal des positions. Ce compromis ne convient pas à des ordres réels. Le profil exclusif et les consommateurs du collecteur restent fermés.
- **Pureté et effets** : le cœur distingue une politique vérifiée d’une capacité garantie. Ne jamais fabriquer une IPv4 ou mettre le trafic tiers à zéro. Réutiliser les poids, le veto et les contrôles de source. Le Worker est seul responsable des I/O ; son point d’entrée technique ne doit pas importer le pilote ou exposer d’API publique.
- **Sonde** : une seule réservation persistante avant émission, y compris si le retour du stockage se perd. La clé doit empêcher deux envois même sur deux invocations concurrentes. D est une clôture exacte, pas l’heure de démarrage du Worker. Relire le bilan depuis le superviseur avant de conclure ; en l’absence de preuve, rester non vérifié. Le lot de huit est un test ponctuel de connectivité et de concurrence, pas une preuve de capacité continue. Un retard du Cron ou d’une connexion ne justifie pas de relance.
- **Portée** : profil temporaire distinct des versions dormantes. Vérifier la régression et la simulation sans vrai réseau ; V4 seulement avec accord ciblé, inventaire et repli attestés. Aucune modification du conteneur, des réservations de calendrier ou de l’autorisation du pilote.

## Revue de l’amendement du 2026-12-28 — P2.1z7b

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**. Le nouveau créneau distant exige un accord distinct du premier.

- Le réveil avancé préserve la clôture, le prix observé, les fenêtres de fraîcheur et le dernier instant de réservation. À +49 s dans la minute précédente il reste 71 s avant S. L’ancien déclencheur à D ne devient pas admissible. Tester le passage de 17:59 à 18:00 et les bornes UTC.
- Dériver le calendrier dans le cœur pur et contrôler la configuration autonome compilée contre ce calendrier. La machine ne calcule aucun délai. L’attente peut durer jusqu’à 120 s ; une interruption après réservation ne permet pas de reprise. Le coût et la durée du réveil ne sont pas ceux d’un pilote.
- Distinguer une trace de refus précoce d’une confirmation SQLite. Aucun corps, prix, secret ni donnée libre dans la trace. Nouvelle identité pour ne pas recycler une autorisation ou une réservation historique. Les profils de budget, l’admission DAY, le conteneur et la veille restent inchangés.

## Revue de l’amendement du 2026-12-28 — P2.1z10

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine de la [journée anticipée](paper-stop-autonomous-early.review.md). Réutiliser les contrôles de budget, sans convertir une preuve DAY ni les huit réponses de la sonde en allocation EARLY. Tester le 429 durable et le refus des profils hybrides.
