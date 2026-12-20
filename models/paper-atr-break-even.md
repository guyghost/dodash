# P2.0l — Seuil de rentabilité adaptatif de C

Statut : normatif (2026-12-20). Simulation historique locale uniquement.

## Constat

19 pertes de C (−64,32 USD) ont eu une clôture positive nette, dont trois seulement à l’exécution. Le palier fixe de [P1.5a](paper-break-even.md) concernait A0, pas C. Comparer séparément C inchangée, FIXED_45 (P1.5a sur C) et ATR_1 (un ATR courant depuis le prix de revient, unité naturelle sans optimisation).

## Résolution pure

`resolvePaperAtrBreakEven(mode, input, atr) → KEEP | TIGHTEN(protection) | INVALID_BREAK_EVEN`. Input du diagnostic NET_AT_CLOSE existant. C ne branche aucun diagnostic. FIXED_45 délègue strictement à `resolvePaperBreakEven`. ATR_1 reprend ses validations et ses exclusions, exige un ATR positif fini et remplace seulement le seuil fixe par `close ≥ A + atr` (LONG) ou `close ≤ A − atr` (SHORT), A prix moyen du broker incluant l’entrée. Mode expérimental inconnu, données invalides ou seuil non fini : INVALID_BREAK_EVEN, abandon du rapport.

`POSITION_MARKED` après règlements de la clôture 5 min : sans position, bougie d’entrée ou ordre en attente → KEEP. `THRESHOLD_REACHED` : B = A / ((1 − s)(1 − f)) en LONG et A / ((1 + s)(1 + f)) en SHORT avec s glissement et f commission MARKET en fractions. TIGHTEN seulement si clôture strictement au-delà de B et stop strictement amélioré. `PROTECTION_CARRIED` : seul stopLossPrice change pour la bougie suivante, pas d’exécution à B garantie. `POSITION_CLOSED` : pas de report à la prochaine position. `REPLAY_COMPLETED` : rapport local exclusif après contrôles. Pas de nouvelle machine ; failed et halted exigent RESET humain.

## Invariants

1. Même protection ordinaire et priorité des stops et ordres admis, pas de réinterprétation de mèche, de frais doublés ni de modification de cible. Aucun accès futur. Le stop ne recule pas.
2. Adaptateurs diagnostiques existants dans Vitest seulement. Pour retrouver le produit absent de la signature du modèle, vérifier une bijection (heure de clôture, prix de clôture) sur la grille historique et utiliser le snapshot contemporain ; refuser ambiguïté ou absence. Ne pas modifier les sources figées, l’agent actif, les campagnes ou le capital (4 × 10 000 USD).
3. Distinguer armement et sortie effectivement avancée, gains écourtés et pertes évitées. Durées en nombre de clôtures observées, pas en minutes continues présumées.

## Vérification requise

- V1 : deux sens, seuil inclusif, coûts et refus, bougie d’entrée, attente, stop plus fort, conservation des autres champs et équivalence fixe.
- V2 : reproduire C, deux passes agent/miroir par règle, 19 196 lignes, armements identiques après la décision, sans ordre en attente, antérieurs à la sortie, empreintes stables.
- V3 : rapprocher les 19 pertes et les 72 gains témoins, heures des sorties, nouvelles entrées, net, frais, risque, +4 pb et concentration hors meilleure journée. Pas de promotion sur ce seul historique.
