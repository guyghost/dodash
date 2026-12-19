# P0.6d — Fenêtre UTC du rejeu miroir paper

Statut : normatif (2026-12-19). Diagnostic local après [P0.6b](paper-passive-protection.md). Pas de changement du [contrat de risque](daily-risk.md), du [rejeu historique](daily-pnl-fidelity.md), des seuils ou du live.

## Constat

[P0.6a](../docs/analysis/paper-market-execution-2026-12-19.md) montre 1 152 lignes BOOK, les premiers écarts par produit affecté concernent `dailyPnl` à minuit UTC. Le [runtime](../apps/agent/src/trading-agent.ts) ouvre la fenêtre au réveil, sur le dernier mark accepté et le portefeuille antérieur au règlement. Après règlement il réévalue avec le mark du créneau, avant admission, puis publie le portefeuille final. Le [rejeu](../packages/backtest/src/replay.ts) ouvre la fenêtre après règlement sur la clôture courante. Marquer à la clôture courante est correct pour l’évaluation mais pas pour reproduire la base initiale de l’agent lorsqu’une position ou une limite franchit minuit.

## Résolution pure

Réutiliser `resolvePaperDailyRisk` et `resolveDailyRiskWindow` de [daily-risk.ts](daily-risk.ts) ; ne pas introduire une seconde formule de perte. `resolvePaperReplayDailyRisk({ phase, currentWindow, currentDailyPnl, wakeAt, valuation })` retourne la fenêtre et son PnL ou un échec explicite `INVALID_REPLAY_DAILY_RISK` si l’horloge ou la valorisation requise par ce diagnostic est incohérente. L’agent reste indépendant, aucune lecture de sa trace par le moteur.

| Étape | Livre et marque | Effet |
|---|---|---|
| `OPEN` | portefeuille précédent, dernier mark daté accepté | ouvrir si changement de jour ; à plat sans mark, cash seul |
| `BEFORE_RISK` | après éventuel règlement passif, marque courante | évaluer le PnL transmis aux gardes locale et consolidée, sans réouvrir |
| `PUBLISH` | après tout MARKET, même marque courante | publier le PnL après frais, y compris sans nouvelle intention ; conserver cette marque pour le prochain réveil |

Calcul local synchrone dans chaque pas existant ; pas de nouvelle machine. L’acteur multi conserve la décision d’admission. Si les données exigées manquent, arrêter le diagnostic sans fabriquer de parité ni déclencher d’action distante.

## Invariants

1. **J1 — Isolation.** `PREVIOUS_MARK` uniquement en diagnostic A0 5 min `PAPER_WAKE` et `SETTLEMENT_CLOSE`. Conserver `CURRENT_CLOSE` par défaut et dans les témoins P0.5–P0.6b. Indiquer la variante dans le manifeste et rejeter une comparaison mal étiquetée. Aucun changement de risque, courtage, stratégie, archive ou campagne.
2. **J2 — Temporalité.** Une ouverture par jour et par poche à l’heure du réveil UTC nominal T+1 ms. Le règlement de T ne change pas rétroactivement la base d’ouverture. Aucune utilisation de la bougie en formation, d’un coût moyen comme mark, du cash seul sur position ouverte ou d’une exposition extérieure. Une marque datée stale demeure admissible pour la continuité selon le contrat paper ; le flux diagnostic impose en plus sa grille continue. À plat initialement, l’échauffement ne produit aucun fill.
3. **J3 — Consolidation.** Avant la première proposition de la journée, rouler les quatre poches à partir de leurs propres états antérieurs. Les poches non encore visitées ne consomment pas la nouvelle bougie en avance. Publier ensuite chaque contribution en ordre BTC, ETH, SOL, XRP avec réservations inchangées. À `dailyPnl <= -maxDailyLoss`, interdire l’augmentation suivant les gardes existantes ; ne pas bloquer une réduction légitime sans inversion ni contourner le coupe-circuit.
4. **J4 — Preuves.** Journaliser par poche et jour la base, la marque antérieure, le livre avant règlement et les évaluations du premier pas. Rapprocher aussi les refus et les valeurs publiées, pas seulement le PnL terminal. Comptabiliser les écarts de signaux indépendamment. PP6 reste soumis aux deux périmètres, à la couverture, à la répétition et à la reprise identique.

## Vérification requise

- **V1 / J1–J2** : contrat incompatible, première journée à plat, position longue et courte franchissant minuit, variation de la marque courante sans modification de la base, changement de date et deuxième pas stable. Vérifier l’absence de substitution du prix moyen.
- **V2 / J2–J3** : règlement LIMIT et sortie MARKET avec frais à minuit, expiration, absence d’ordre, seuil exact puis juste en deçà, concurrence entre deux poches, réduction et inversion. Contrôler le PnL réellement présenté au risque et le PnL publié.
- **V3 / J4** : deux périmètres de 19 196 lignes, témoins reproduits, journal des écarts par produit/jour, aucune neutralisation des signaux, deux passages et reprise, rapport local séparé. Ne pas exiger de refus sur l’archive si les seuils ne sont jamais atteints.
