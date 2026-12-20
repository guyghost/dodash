# P2.0m — Délai après un stop-loss

Statut : normatif (2026-12-20). Diagnostic local sur la variante C.

## Constat

Sur 109 entrées suivant une sortie du même actif, dix décisions interviennent avant une heure. Cinq suivent un PAPER_STOP_LOSS (−7,26 USD) et cinq un autre motif (+11,88 USD). Les premières ne concernent que BTC et SOL. N’en déduire ni seuil optimal ni réglage par actif ou volatilité.

## Résolution pure

`resolvePaperReentry(mode, triggeredAt, lastTradeAt, lastFixedStopAt) → KEEP | WAIT | INVALID`. Horodatages en millisecondes entières sûres positives ou nulles ; absence de transaction ou de stop représentée par null. Date future, stop sans transaction ou postérieur à celle-ci, mode inconnu → INVALID. Un stop plus ancien que la dernière transaction est sans effet ciblé.

- `STOP_EXIT` : observer seulement les sorties MARKET de motif PAPER_STOP_LOSS du moteur courant par produit. Le règlement attendu à clôture + 1 ms doit coïncider avec lastTradeAt pour agir et être contrôlé dans les traces (remplissage total et position à plat). Aucun transfert entre produits ou passes. Aucun historique de C injecté aux variantes.
- `ENTRY_FILTERED` uniquement à plat, après la politique ordinaire : C → KEEP ; ALL_60 → WAIT si dernière transaction présente et délai strictement inférieur à 3 600 000 ms ; STOP_60 → même règle seulement si la dernière transaction correspond au stop fixe observé. À égalité KEEP. WAIT renvoie une liste vide sans réallocation ni remplacement différé. Pas de nouvelle machine, failed et halted exigent RESET humain.
- `REPLAY_COMPLETED` : comparaison locale exclusive après vérifications. Échec ou divergence → abandon sans rapport.

## Invariants

1. Ne jamais raccourcir le délai courant ni bloquer une réduction, une sortie, un règlement ou une protection. Un ordre expiré ne redémarre pas le délai. Aucun usage futur, aucune modification de taille, du veto SHORT, du suivi ATR, du risque ou des frais.
2. Quatre poches de 10 000 USD. Banc Vitest uniquement ; aucune modification des moteurs figés ou campagnes, aucune activation. Même délai dans les deux sens. Pas de recherche de seuils complémentaires sur cinq observations.
3. Distinguer décision et remplissage, signal bloqué et entrée perdue. Ne pas confondre stop suiveur ou PRIOR_STOP avec PAPER_STOP_LOSS.

## Vérification requise

- V1 : modes, bornes à la milliseconde, absence, ancien stop, données invalides, délai initial conservé.
- V2 : deux passes agent/miroir par bras sur 19 196 lignes, C identique au témoin, 35 stops fixes de C vérifiés contre P2.0d, rapprochement des sorties et décisions bloquées, empreintes stables.
- V3 : net, commissions, baisse maximale, exposition, +4 pb, entrées communes, perdues et nouvelles, résultat hors meilleure date et concentration par actif. Pas de promotion sur cet historique.
