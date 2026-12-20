# Revue — Sensibilité de la distance du stop suiveur (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-atr-distance.md).

- Deux perturbations symétriques de 20 % des seuls multiplicateurs de distance, sans recherche de meilleur seuil par actif. Les planchers peuvent neutraliser la modification.
- La fonction ne remplace ni la politique de sortie ni le calcul de protection partagé. Un stop plus large peut restituer davantage de gain ; la non-régression d’un stop porté ne garantit pas un risque économique égal entre trajectoires.
- La comparaison historique doit conserver l’ordre des règlements et la priorité des protections, y compris en présence d’un ordre passif. Aucun gain théorique de sommet n’est comptabilisé dans le portefeuille.
