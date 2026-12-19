# Revue — Sortie temporelle à perte nette (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine, hors production.

- Une échéance calculée depuis l’exécution suffit ; aucun état persistant supplémentaire. Les prix moyens du broker incorporent déjà la commission initiale.
- La proposition doit intervenir après identification des ordres ordinaires et avant admission au risque, jamais par remplacement d’un règlement ou d’un signal de protection. Tester explicitement cette priorité dans les deux moteurs.
- Le diagnostic statique est défavorable. Un éventuel rejeu complet mesure les occasions libérées, sans choisir une variante SHORT seule sur neuf observations ni ajuster le délai après coup.
- Le [modèle](paper-time-exit.md) n’autorise aucune configuration active. Une validation indépendante resterait nécessaire même si le rejeu historique s’améliorait.