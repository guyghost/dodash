# Revue — Confirmation directionnelle des entrées breakout (2026-12-19)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (revue technique du [protocole](paper-breakout-regime.md), sous réserve d’accord humain).

- **Pureté.** Le [filtre existant](paper-signal-policy.ts) connaît déjà les deux régimes et les utilise pour les refus opposés et les multiplicateurs. Extraire ces prédicats sans modifier les comparaisons historiques. Filtrer les candidats retenus, jamais la liste brute : le seuil EMA dépend de la présence d’autres signaux du même côté.
- **Effets.** Les deux consommateurs sont [l’interpréteur](../apps/agent/src/interpreter.ts) et le [rejeu](../packages/backtest/src/replay.ts). Passage explicite uniquement dans les adaptateurs de diagnostic, sans nouvelle option d’exploitation. Vérifier la parité plutôt que transférer des décisions entre moteurs.
- **Risque.** Conserver les contrôles de risque et tous les chemins de sortie ; la suppression d’une entrée peut évidemment modifier les positions ultérieures. La table générique de permissions ne convient pas pour isoler une seule variable.
- **Limites.** Réduction de l’exposition et du nombre de trades possible ; comparer les coûts et le recul maximal au PnL, sans augmenter la taille des positions. L’archive de travail est déjà connue, les résultats resteront exploratoires. Aucun accès à la validation prospective de P1.1b.
