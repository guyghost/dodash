# Revue — Préparation de la collecte autonome C (2026-12-22)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-stop-autonomy.md).

- Séparer la réservation par tentative du livre C évite de réécrire les preuves de la journée. L’horloge et les résultats sont injectés ; le modèle décide seul de l’admission et des veto. Le transport fictif ne possède aucun moyen d’appeler le marché.
- La charge est comptée dès la réservation. Une coupure peut donc surestimer les envois, choix conservateur préférable à une relance incertaine. Aucun crédit pour les réponses perdues ou les tentatives arrêtées.
- Les plafonds de départ en fenêtre glissante peuvent refuser un lot autorisé par la seule grille nominale. C’est volontaire. Ils ne représentent pas les coûts pondérés de l’API ni les autres utilisateurs de l’IP.
- La veille en lecture seule teste la visibilité depuis un processus distinct, pas une infrastructure indépendante. Le STOP est local et durable, pas une garantie d’annulation réseau. Les scénarios adverses doivent rester séparés du bilan nominal.
- Un plan dérivé de la trace passée ne mesure pas l’effet de latences variables sur les décisions. Aucune promotion de stratégie, connexion distante, programmation ou autorisation publique ne découle de cet essai.
