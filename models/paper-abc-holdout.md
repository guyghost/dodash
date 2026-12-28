# P1.6 — Validation indépendante du filtre SHORT et du suivi ATR

Statut : normatif (2026-12-19). Protocole proposé, soumis à validation humaine avant implémentation. [Paramètres préenregistrés](paper-abc-holdout.json). Ce manifeste de recherche n’est pas un fichier de démarrage.

## Constat

Sur l’archive descriptive du 15 décembre, [A et B](../docs/analysis/paper-short-entry-2026-12-19.md) produisent +68,21 et +97,00 USD. [C](../docs/analysis/paper-atr-trailing-2026-12-19.md) atteint +119,85 USD, mais trois entrées LONG absentes représentent 79,68 % de son avantage sur B. La fenêtre [P1.1b](paper-breakout-holdout.md) reste strictement réservée à sa comparaison à deux bras. Ne pas exploiter ses résultats pour ajuster P1.6.

## Résolution pure

`resolvePaperAbcHoldout({asOf, manifest, grid, arms}) → {status, filter, trailing}`. Statuts de recherche, jamais de commande de campagne. Aucun nouvel état durable, ordonnanceur ni effet d’exécution réel. Évaluer les comparaisons dans l’ordre préenregistré, pas par choix du meilleur résultat après coup.

- `WINDOW_REQUESTED` : horloge non valide → `INVALID`. Avant le 22 janvier 2027 à 00:00 UTC → `WAITING` sans requête, accès à une archive ou publication de résultats partiels. Sinon autoriser la capture manuelle des seules bougies publiques Hyperliquid. Échauffement à partir du 5 janvier 07:20 UTC, décisions sur les débuts de bougie du 6 janvier 00:00 inclus au 22 janvier 00:00 exclu. Première clôture à 00:05 UTC le 6 janvier. 200 + 4 608 bougies par actif, 18 432 observations par bras. Aucun déplacement de fenêtre. Capturer dès la fin : marge théorique de 16 h sur 5 000 bougies, disponibilité non garantie.
- `ARCHIVE_CHECKED` : vérifier protocole, horodatage de capture entre la fin et l’horloge, intégrité SHA-256, OHLCV, ordre, intervalle et couverture exacte. Refuser tout mélange avec P1.1b ou l’historique. Fichiers dédiés, création exclusive, manifeste en dernier. Les seuls effets suivants sont la lecture hors ligne et la production d’un rapport local distinct.
- `ARMS_VERIFIED` : vérifier exactement A/B/C, configurations, versions stables avant/après, même jeu de données, `MATCH` sur 18 432 clés et deux passes identiques par moteur et par bras. Refuser preuves manquantes, incohérence des soldes ou métriques non finies. Échec de validation → `INVALID`, aucun classement. Une trajectoire identique entre deux configurations distinctes est possible ; vérifier les paramètres effectifs indépendamment des traces, ne pas fabriquer un écart.
- `METRICS_CHECKED` : `INCONCLUSIVE` si un bras a moins de 30 clôtures ou si un PF ou Sharpe nécessaire à B ou C est indisponible. Pas de remplacement par zéro. Sinon appliquer les tests suivants aux valeurs non arrondies.
- `FILTER_EVALUATED` : B confirmé seulement si son net consolidé dépasse strictement celui de A et passe la porte ci-dessous. Sinon `NOT_CONFIRMED`, effet ATR `NOT_TESTED` pour le verdict, même si C gagne davantage ; publier quand même C.
- `TRAILING_EVALUATED` : après confirmation de B seulement, C doit dépasser strictement B en net et passer la même porte par rapport à A. Sinon `FILTER_ONLY` ; succès → `FILTER_AND_ATR`. Toujours publier les écarts B−A, C−B et C−A, y compris le recul de C par rapport à B. Un résultat favorable est un critère de recherche, pas une preuve de significativité ni une promotion.

Porte des candidats : net positif, profit factor > 1,15 sur clôtures nettes, Sharpe `CALENDAR_365` positif sur 4 608 observations de cinq minutes, drawdown maximal ≤ celui de A et ≤ 0,25 en fraction. Pour chaque comparaison évaluée, `filter` et `trailing` valent `CONFIRMED` ou `NOT_CONFIRMED`, sinon `NOT_TESTED`.

## Invariants

1. Un seul jeu de quatre séries dans l’ordre BTC, ETH, SOL, XRP. Trois portefeuilles indépendants à plat de 40 000 USD chacun, sans transfert de trésorerie, ordres, réservations, protections ou état quotidien entre eux. Paramètres A0 de [parité](paper-replay-prior-stop.md) : règlement à la clôture suivante, réveil MARKET +1 ms, ancre de règlement, marque précédente et stop prioritaire. Même taille, coûts et plafonds configurés ; l’exposition réalisée peut différer.
2. A = A0 complet. B = A avec [veto sur les seules ouvertures SHORT breakout sans autre contributeur](paper-short-entry.md). C = B avec uniquement [atrAdaptiveTrailing](paper-signal-policy.md) et ses multiplicateurs existants. Conserver `allowShort`, MAX et dimensionnement par risque. Jamais de `atrAdaptiveMode`, break-even, sortie temporelle ou exception par actif. Aucune optimisation sur les prix de janvier.
3. Décompter séparément propositions omises, ordres, refus et exécutions. Valoriser toute position ouverte à la dernière clôture, sans liquidation fictive ni frais doublés. Publier réalisé, latent, limites en attente, réservations, net par actif, frais, exposition et drawdown. Distinguer entrées communes, perdues et ajoutées par produit, sens, instant et prix ; une position résiduelle n’est pas une clôture. Documenter la concentration de l’écart sans en faire un nouveau seuil.
4. Aucun accès anticipé, aucun secret, ordre réel, déploiement, modification de P1.1b ou lancement de P1.7. Les états `failed` et `halted` exigent toujours `RESET`. La simulation de contrôle utilise uniquement des données factices ou historiques clairement séparées, sans verdict prospectif publiable.

## Vérification requise

- V1 : calendrier UTC, non-recouvrement y compris échauffement, garde avant tout I/O, 4 808 bougies exactes, trou/doublon, altération, mauvais protocole, archive et rapport jamais écrasés.
- V2 : reproduction des trois témoins historiques, B commun aux deux études, veto et option ATR effectifs dans les deux moteurs ; aucun état partagé, aucune dépendance aux résultats P1.1b. Tester aussi deux trajectoires identiques et une configuration permutée.
- V3 : simulation technique de la fenêtre complète, 12 exécutions, parité et répétition, fin ouverte LONG/SHORT et limite non réglée, rapprochement des frais et positions.
- V4 : 29/30 clôtures, PF absent ou égal à 1,15, Sharpe nul, égalités de net et de drawdown, C supérieur sans confirmation de B, C moins bon que B, succès hiérarchique, aucun effet sur les campagnes.

## Amendement 2026-12-19 — P1.6a, déclenchement facultatif

Sous réserve d’approbation humaine du [planificateur local](paper-holdout-schedule.md), permettre aussi le déclenchement automatique du collecteur dédié après clôture et sa relecture hors ligne. Cette exception concerne uniquement le déclenchement de la capture : aucune installation implicite, aucun changement de fenêtre, de preuve, de comparaison ou de règle de verdict. Le rejeu reste manuel.

## Amendement 2026-12-28 — P2.1z10, journée anticipée

La réservation de P1.1b reste exclusive à ses deux bras pour toute recherche. La seule exception opérationnelle proposée est le [pilote EARLY sous embargo](paper-stop-autonomous-early.md), sans chevauchement avec P1.6, y compris son échauffement. Aucun accès anticipé, partage de données, résultat ou changement de protocole de P1.6.
