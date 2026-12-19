# Revue — Capture Cloudflare privée de janvier (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [modèle](paper-holdout-cloud.md), après accord humain. Provisionnement et activation à autoriser explicitement.

- La lecture R2 du compte paper est disponible. Les noms proposés étaient libres lors du contrôle initial. Vérifier à nouveau avant création. Aucun besoin de changer les quatre Workers paper ni les agents.
- La présence du manifeste et des données dans un seul objet évite une demi-publication. La condition d’absence est nécessaire même avec sérialisation. L’enveloppe ne remplace pas la validation des octets ; le SHA ne certifie pas l’origine.
- Le chargeur actuel initialise aussi les indicateurs. Séparer la validation de preuve des dépendances locales et contrôler le retour complet par export, sans filtre ou ajustement des données. R2 privé, aucun accès public aux archives.
- Le cron est récurrent et ne porte pas d’année. Limiter par le modèle à 2027 et prévoir son retrait. Le contrôle d’horloge protège aussi d’une livraison tardive. Une indisponibilité de 16 h reste possible ; vérifier manuellement après clôture. Surveiller la consommation et les erreurs, sans journaliser les bougies.
