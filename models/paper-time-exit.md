# P1.5f — Rejeu de sortie temporelle à perte nette

Statut : normatif (2026-12-19). Proposition non implémentée, diagnostic local uniquement.

## Constat

[À 15 minutes](../docs/analysis/paper-combined-2026-12-19.md), 21 des 50 positions en perte nette sont redevenues gagnantes. L’écart statique de −40,13 USD ignore les occasions ultérieures. Tester une seule hypothèse symétrique, sans optimisation par actif, sens ou horizon : la disponibilité libérée compense-t-elle les reprises sacrifiées ?

## Résolution pure

`resolvePaperTimeExit({mode, intervalMs, enteredAt, closeAt, positionQuantity, averagePrice, close, feeBps, slippageBps, pending, existingExit}) → KEEP | PAPER_TIME_EXIT | INVALID_TIME_EXIT`. `OFF` par défaut. `LOSS_AT_15M` seulement sur le [filtre ciblé](paper-short-entry.md), sans break-even. Deux moteurs de diagnostic ; aucun paramètre public.

- `POSITION_MARKED` : après règlements et sorties ordinaires, en position sans ordre en attente ni réduction proposée, vérifier à la clôture exacte `closeAt − enteredAt = 900000` ms, depuis le fill et non l’admission. Ne jamais reporter ni répéter l’essai. Toute autre échéance conserve l’existant.
- `TIME_CHECKED` : avec A le prix moyen incluant les frais d’entrée, C la clôture et s/f le glissement et la commission MARKET en fractions, perte stricte si LONG `C(1−s)(1−f) < A` ou SHORT `C(1+s)(1+f) > A`. Égalité : conserver. En mode actif, données incohérentes (chronologie, intervalle différent de 300000 ms, prix non positifs, non finis, coûts hors [0,1[) : invalider le rejeu.
- `PAPER_TIME_EXIT` propose la réduction MARKET intégrale au circuit normal d’allocation, de risque et d’exécution simulée. Aucun remplissage garanti. Pas de réentrée au même pas, pas de mutation du carnet par le modèle. Aucun changement de machine, de `failed`, `halted` ou `RESET`.

## Invariants

1. Un stop prioritaire, une sortie ou une limite existante prime toujours. Ne jamais inverser une position ou réécrire un ordre. Pas de lecture future ni de temporisateur durable.
2. Archive descriptive du 15 décembre uniquement ; mêmes quatre poches et coûts. Aucune donnée prospective, aucun effet externe hors rapport local. Aucun déploiement automatique.
3. Distinguer proposition, refus et exécution. Rapporter résultat complet, frais, exposition, recul maximal, premières divergences, entrées communes, ajoutées et perdues. Ne pas additionner des écarts théoriques au portefeuille.

## Vérification requise

- V1 : OFF, à plat, avant/à/après 15 minutes, LONG/SHORT, équilibre et deux côtés du seuil, rapprochement au broker et données invalides.
- V2 : règlements, stop prioritaire, sortie ordinaire et limite en attente préservés, pas de double sortie ni de transfert lors d’une réouverture.
- V3 : contrôle P1.5d identique, 19 196 lignes MATCH par configuration, répétitions des deux moteurs, rapprochement des décisions et des frais.

## Amendement 2026-12-19 — Vérification locale

Implémentation limitée au banc hors ligne après validation humaine. [Résultat P1.5f](../docs/analysis/paper-time-exit-2026-12-19.md) : 51 propositions exécutées, −37,33 USD relativement au témoin. Variante écartée ; aucune activation.
