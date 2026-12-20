# P2.0k — Sensibilité de la distance du stop suiveur

Statut : normatif (2026-12-20). Historique local seulement.

## Constat

Les 29 sorties par stop suiveur de C rapportent 64,18 USD pour 89,64 USD de gains positifs maximaux observés (meilleure clôture antérieure nette ou réalisation, hors mèches). Le manque à gagner rétrospectif ne prédit pas l’effet d’un changement de distance. Les 15 PRIOR_STOP sont distincts.

## Résolution pure

`resolvePaperAtrDistance(mode, options) → options | INVALID` sur les options effectives C, suivi ATR actif. `PROTECTION_RESOLVED` : conserver les options pour C ; pour TIGHT et WIDE ne remplacer que `trailAtrMultTier1MultiMinute` et `trailAtrMultTier2MultiMinute`. Valeurs de départ obligatoires 1,25 et 1,00 (défauts si absentes). TIGHT : 1,00 et 0,80 ; WIDE : 1,50 et 1,20. Mode inconnu, suivi inactif ou distance initiale inattendue → INVALID, interrompre. `REPLAY_COMPLETED` : rapport local exclusif après contrôles, aucun résultat si divergence. Pas de nouvelle machine ni transition active ; failed et halted exigent RESET humain.

## Invariants

1. Aucun changement de stop initial, cible, seuils d’activation, planchers de distance et de gain, stagnation, priorité ou monotonie du stop. Une distance élargie ne desserre jamais un stop déjà acquis dans la trajectoire. Aucun usage des maxima futurs.
2. Banc Vitest uniquement, même archive et quatre poches de 10 000 USD, allocation, signaux, veto et frais de C. Aucune combinaison, activation, campagne prospective ou modification de source figée.
3. Le diagnostic de capture est descriptif, pas une règle de sortie. Comparer les trajectoires intégrales, réentrées comprises.

## Vérification requise

- V1 : modes, refus, immutabilité, stop initial et cible identiques, deux paliers LONG et SHORT, planchers et stop acquis.
- V2 : deux passes agent/miroir par bras, 19 196 lignes concordantes, reproduire C, sources avant/après et empreintes stables, vérifier effets sur protections et absence de recul du stop porté.
- V3 : net, frais, baisse maximale, exposition, +4 pb, composantes par actif et entrées communes/perdues/nouvelles, écart hors meilleure date ; aucune promotion sur cet échantillon.
