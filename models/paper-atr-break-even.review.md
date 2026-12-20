# Revue — Seuil de rentabilité adaptatif de C (2026-12-20)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [protocole](paper-atr-break-even.md).

- Le témoin fixe isole le changement d’activation par rapport à P1.5a, sans mêler les résultats A0 et C. Un ATR n’est pas choisi par maximisation des profits.
- L’armement intervient uniquement après le règlement, jamais au prix idéal rétrospectif. Le broker peut réaliser une perte malgré le stop. Aucun nouveau chemin d’exécution.
- La clé heure/prix est unique sur les 19 196 observations de cette archive et doit être contrôlée à chaque rejeu. Elle n’est pas un identifiant de production.
- Les positions armées mais dont la sortie est inchangée ne comptent pas comme des gains sauvés. Rapporter les trajectoires divergentes et la fragilité des écarts sur un historique réutilisé.
