# P2.0n — Plafond d’ouverture après frais et glissement

Statut : normatif (2026-12-20). Simulation locale sur C.

## Constat

C plafonne déjà les ouvertures à 6 pb de l’équité de la poche, plancher 2 USD, divisés par la distance du stop hors coûts. Sur 113 positions, 21 excèdent ce budget au stop de base frais inclus et cinq pertes le dépassent réellement. Les 197 clôtures à plusieurs positions sont toutes de même sens. Une faible exposition moyenne n’est pas une invitation à augmenter le levier.

## Résolution pure

`resolvePaperRiskAllocation(mode, input: PaperRiskBoundsInput, broker: {makerFeeBps,feeBps,slippageBps}) → PaperRiskBounds | INVALID`. Modes fermés C, NET_STOP, NET_BUFFER. `BOUNDS_REQUESTED` : calcul ordinaire `computePaperRiskBasedAllocationBounds` ; C et position non nulle → résultat inchangé. Mode inconnu ou ouverture expérimentale incohérente → INVALID, abandon du rapport. Périmètre historique : politique par défaut, shorts permis, budget actif, capital et prix positifs, ATR positif fini, plafond positif, stop 50 pb ou 1,8 ATR, coûts finis non négatifs inférieurs à 10 000 pb. Refuser les bases, stops ou pertes unitaires non positifs ou non finis.

`ENTRY_SIZED` : pour chaque sens d = +1 LONG ou −1 SHORT, prix de décision P (LIMIT passive sans spread), m commission maker, f commission MARKET et s glissement en fractions. A = P × (1 + d m). S = A − d × (max(0,005 A ; 1,8 ATR) + marge), marge nulle pour NET_STOP et un ATR pour NET_BUFFER. F = S × (1 − d s). Perte par unité = d × (A − F) + f F. Retenir le maximum des deux pertes car le sens n’est pas fourni au calcul du plafond. Notionnel autorisé = min(plafond ordinaire, P × max(2 USD, 0,0006 × cash) / perte maximale). Ne modifier que ce plafond, jamais le stop lui-même. `REPLAY_COMPLETED` : rapport local exclusif après contrôles. Pas de nouvelle machine, failed et halted exigent RESET humain.

## Invariants

1. Même collatéral, signaux, confiance, prix, coûts, allocation MAX, veto et protections. Aucun changement des réductions. Pas de levier ajouté, pas de redistribution, aucun paramètre par actif. La marge est un scénario de dépassement du stop pour le dimensionnement, pas une garantie de perte maximale.
2. Seules les données connues à la décision sont lues. Comparaison Vitest isolée, mêmes quatre poches de 10 000 USD et limites ; aucune source figée, campagne ou configuration active modifiée.
3. Distinguer notionnel et capital réservé, exposition et risque, perte théorique et réalisée. Aucune extrapolation des corrélations observées à une allocation future.

## Vérification requise

- V1 : témoin et positions inchangés, budgets, coûts, deux sens, distance fixe ou ATR, marge, plancher, absence de mutation, modes et données invalides.
- V2 : reproduire C, deux passes agent/miroir par configuration, 19 196 lignes concordantes, sources et résultats stables, contrôler les budgets sur chaque ouverture et les quantités des sorties.
- V3 : comparer net, commissions, stress +4 pb, exposition, baisse maximale, pertes au-delà du budget, rendement par dollar engagé, entrées communes/perdues/nouvelles et concentration temporelle. Aucune promotion sur cette archive.
