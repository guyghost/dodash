# Revue — Règlement des sorties ETH/XRP, limites et risque consolidé (2026-12-25)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de l’accord humain.

- Le [modèle](paper-stop-settlement.md) garde la décision pure et la vérification des preuves séparées des effets. Le courtier paper calcule les ventes ; la machine valide les montants sans reprendre le solde d’une autre branche. La neutralité du pas 16 est une condition d’entrée, pas une règle générique de fusion.
- Les cinq scénarios n’ont plus de limite active. Les cas de réservation sont donc des tests synthétiques distincts, pas une réinterprétation du journal P2.1p. Exiger une annulation prouvée avant vente en cas de parent concurrent. Une issue incertaine ne vaut jamais annulation.
- Le manque de profondeur ETH ne justifie ni d’inventer un prix ni d’effacer la sortie XRP. Enregistrer le lot à titre conservatoire, bloquer les augmentations et distinguer ce bilan d’un portefeuille disponible pour reprise.
- Le contrôle consolidé existant doit prendre en compte toute réservation résiduelle avant de tester une hausse. Ses sondes sont isolées ; elles ne valent ni admission individuelle ni exécution. Aucun changement de seuil, d’horloge de référence, de pilote ou de service distant.
- Les limites de ce scénario interdisent de conclure à une reprise générale, à une performance de marché ou à une disponibilité continue. Une étape ultérieure devra traiter la reprise et le passage UTC.
