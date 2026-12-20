# Revue — Prise de bénéfice immédiate, simulation historique (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** du [protocole](paper-immediate-take-profit.md), sous réserve de validation humaine.

- Le modèle pur transforme une décision déjà arbitrée, pas les conditions de déclenchement. Les deux interpréteurs connaissent le marché forcé. Aucun calcul de politique dans l’orchestration.
- Un prix de mèche serait rétrospectif : vérifier le prix effectivement réglé à partir de la clôture, indépendamment du modèle. Les tests de collisions complètent la parité, insuffisante pour détecter un défaut partagé.
- Le test doit rester extérieur aux sources du témoin et aux campagnes réservées. Une tentative avancée peut changer les signaux suivants : comparer les trajectoires entières, pas uniquement les sorties appariées.
- Échantillon déjà exploré, concentration sur BTC, coût de sortie et risque de sélection. Aucun classement automatique, aucune promotion ni suppression des 35 stops observés.
