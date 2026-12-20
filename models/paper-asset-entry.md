# P2.0b — Diagnostic des entrées BTC et XRP dans le simulateur

Statut : normatif (2026-12-20). Étude descriptive locale uniquement.

## Constat

Sur [l’archive historique](../docs/analysis/paper-abc-assets-2026-12-20.md), les 23 LONG BTC de C perdent 2,90 USD et les sept SHORT XRP 6,69 USD. Les [trades A0](../docs/analysis/evidence-paper-direction-2026-12-19.json) montrent que les 17 SHORT BTC breakout seuls gagnent 11,26 USD mais perdent 1,86 USD sans leur meilleur trade. Les sept SHORT XRP EMA seule perdent 6,69 USD, encore −2,10 USD sans leur pire trade. Les gains comptables retirés ne prédisent pas un rejeu avec de nouvelles occasions.

## Résolution pure

`resolvePaperAssetEntry(variant, positionQuantity, order) → KEEP | OMIT_LONG | OMIT_SHORT | INVALID`. Dans un test Vitest isolé, observer uniquement l’unique intention nette de l’allocateur MAX A0 après dimensionnement et avant risque. Conserver le suivi ATR de C dans tous les bras ; aucune nouvelle transition ni machine. Comparer quatre configurations fermées sur la même archive du 28 novembre au 15 décembre 2026 :

1. `C` reproduit [le témoin](paper-abc-economic.md) : à plat, omettre uniquement un SELL attribué à breakout seul.
2. `BTC_RESTORE_SHORT` : comme C, mais laisser aussi passer les SHORT breakout seuls BTC. Ne pas imposer l’exécution.
3. `BTC_NO_LONG` : comme C, mais omettre les BUY à plat sur BTC. Diagnostic de contribution, pas une stratégie recommandée.
4. `XRP_NO_SHORT` : comme C, mais omettre toutes les ouvertures SELL XRP, confluences comprises.

`ALLOCATION_COMPLETED` : `KEEP` laisse le chemin ordinaire ; les omissions suivent `NO_ACTION` sans réallouer les signaux minoritaires. Configuration, produit, sens, contributeurs ou position invalides → `INVALID` et abandon du rapport. `REPLAY_COMPLETED` : divergence agent/miroir, répétition différente ou témoin non conforme → échec fermé sans résultat exploitable. `failed` et `halted` gardent leur exigence de `RESET` humain. Seuls effets permis : lecture historique et rapport local explicite, sans écrasement.

## Invariants

1. Aucun filtrage d’une position ouverte, réduction, protection, règlement ou `PRIOR_STOP`. Aucune modification des paramètres, du risque ou des règles d’exécution. Quatre poches de 10 000 USD, mêmes frais et glissement. Aucun bras combiné ni recherche de seuil.
2. Ne pas modifier le [banc de janvier](../apps/agent/scripts/paper-abc-sandbox.mjs), ses empreintes, les variantes A/B/C enregistrées ou l’agent déployable. Pas d’accès aux données prospectives, de réseau ni de déploiement. Aucun choix automatisé ou promotion.
3. Séparer intentions omises et exécutions. Attribuer les entrées aux contributeurs de l’ordre réellement rempli, et non aux signaux de sortie. Rapprocher les trades du net, conserver les frais des deux côtés et la direction. Les écarts appariés sont descriptifs, pas des observations indépendantes.

## Vérification requise

- V1 — Matrice témoin et variantes, quatre actifs, deux sens, breakout, EMA, confluence, positions ouvertes et données invalides.
- V2 — Deux passes agent et miroir par bras, 19 196 lignes concordantes par comparaison, empreintes répétées, omissions identiques, rapprochement exact des traces C avec P1.5g et des économies par actif avec P2.0a. Identité des sources avant/après.
- V3 — Vérifier l’absence de remplissage interdit, les sommes de P&L et de frais, la ventilation par contributeurs, les entrées communes, absentes et nouvelles. Publier net, drawdown, frais, exposition, nombre de trades, sensibilité à +4 pb et écart hors meilleure journée commune. Examiner les trades BTC et XRP individuellement. Aucune extrapolation aux périodes réservées.
