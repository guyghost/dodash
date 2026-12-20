# P2.0e — Prise de bénéfice immédiate, simulation historique

Statut : normatif (2026-12-20).

## Constat

Les [14 premières tentatives de prise de bénéfice de C](../docs/analysis/paper-exit-cost-2026-12-20.md) suggèrent +3,82 USD pour le marché à positions constantes. Une seule comparaison BTC pèse +3,85 USD. Vérifier les nouvelles opportunités et le risque avant toute conclusion.

## Résolution pure

`resolvePaperImmediateTakeProfit(mode, decision)` intervient uniquement dans un test isolé, après `evaluatePaperOpenPositionExit` et avant allocation. `EXIT_EVALUATED` : `C` rend la décision inchangée. `TP_MARKET` conserve tout sauf `EXIT` de motif `PAPER_TAKE_PROFIT` : même sens, quantité et motif, `forceMarketExecution: true`, `wickTakeProfitPrice: null`. Mode inconnu ou prise de bénéfice incohérente → `INVALID`, abandon. Aucune nouvelle machine : le cycle existant garde allocation, contrôle du risque, exécution, règlement, redémarrage et nouvelles entrées. `REPLAY_COMPLETED` : divergence ou référence invalide → aucun rapport ; sinon écriture locale exclusive sur demande. `failed`/`halted` restent soumis à `RESET` humain.

## Invariants

1. Une seule alternative, sur l’archive historique P2.0b, 4 × 10 000 USD, filtre SHORT, ATR, limites et délais de C. Aucun accès prospectif, réseau, déploiement, réglage par actif ou option active. Ne pas modifier les bancs figés.
2. [Politique ordinaire](paper-signal-policy.md) seule compétente pour détecter la cible, ignorer les mèches d’entrée et donner priorité aux stops. Ne jamais transformer un stop, un retournement ou un signal. Ne jamais contourner `PRIOR_STOP`.
3. Même en cas de mèche, le MARKET simulé prend pour référence la clôture disponible au réveil (+1 ms), jamais la cible ni l’extrême. Glissement défavorable 2 pb, frais 6 pb. Un motif de prise de bénéfice ne garantit pas un gain.

## Vérification requise

- V1 : modes, LONG/SHORT, clôture et mèche, collisions stop/cible, entrée, autres décisions et refus, sans mutation.
- V2 : deux passes par moteur et par mode, 19 196 observations par comparaison, identité des sources avant/après, reproduction exacte des traces et comptes C de P2.0b. Vérifier les propositions des deux moteurs et leur règlement, prix, heure, frais, sens et absence de limite résiduelle pour le TP immédiat.
- V3 : rapprocher net, frais, exposition, drawdown, volumes, entrées communes, perdues, nouvelles, ventilation par actif et comparaison à positions constantes. Tester +4 pb par exécution et retrait de la même meilleure date pour l’écart. En parallèle, P2.0f reste une lecture descriptive des 35 stop-loss de C avec dénominateurs, sans nouveau filtre.
