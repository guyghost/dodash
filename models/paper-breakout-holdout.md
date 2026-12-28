# P1.1b — Validation prospective du retrait de breakout en 5 minutes

Statut : normatif (2026-12-19). Proposition de diagnostic local, sans activation ni collecte planifiée.

## Constat

Le [protocole A0](paper-optimization-campaign.md) qualifie de descriptive l’archive du 28 novembre au 15 décembre 2026. Le miroir y mesure +68,21 USD avec breakout et +43,91 USD sans lui, avec respectivement 0,1804 % et 0,0749 % de drawdown maximal. Ni un redécoupage de ces données ni une sélection par actif après observation ne constitue une validation indépendante.

## Résolution pure

`resolvePaperBreakoutHoldout({asOf, grid, reference, candidate}) → WAITING | INVALID | INCONCLUSIVE | NOT_CONFIRMED | CONFIRMED`. Aucun état d’agent modifié. Codes de diagnostic uniquement.

- `WINDOW_REQUESTED` : `WAITING` avant le 5 janvier 2027 à 00:00 UTC. Pas de résultats intermédiaires. Bougies Hyperliquid 5 min dont le début appartient à [20 décembre 2026 00:00, 5 janvier 2027 00:00[ UTC ; 4 608 décisions par actif, précédées de 200 bougies d’échauffement (19 décembre 07:20 UTC inclus). Archiver les quatre séries complètes dès la fin si possible : 4 808 bougies sur une profondeur de 5 000 ne laissent que 16 heures de marge théorique. Ne jamais déplacer les bornes pour compenser un manque.
- `ARCHIVE_CHECKED` : `INVALID` si OHLCV, empreinte, grille, paramètres, parité ou reproductibilité manquent. Sinon rejouer séparément les deux bras figés de [P1.1](../docs/analysis/paper-breakout-comparison-2026-12-19.md), en ordre BTC, ETH, SOL, XRP, sans nouvelle calibration. Les effets se limitent à la lecture des prix publics et aux fichiers de preuve locaux. Aucune écriture dans l’archive P0.
- `BOTH_ARMS_VERIFIED` : `INCONCLUSIVE` si moins de 30 clôtures par bras ou métrique nécessaire indisponible. Sinon `CONFIRMED` uniquement si le candidat sans breakout améliore strictement le PnL net consolidé sans augmenter le drawdown maximal et passe la porte absolue du protocole A0 (PnL positif, PF > 1,15, Sharpe CALENDAR_365 positif, drawdown ≤ 0,25 en fraction). Sinon `NOT_CONFIRMED`. Ces codes ne sont pas des tests de significativité ni une autorisation de promotion.

## Invariants

1. Une comparaison unique, deux configurations, même fenêtre, quatre poches de 10 000 USD à plat, frais et plafonds identiques. Pas de filtre ETH, de rééquilibrage du risque ni de troisième variante.
2. Utiliser la [parité miroir](paper-replay-prior-stop.md) et ses deux moteurs. Empreintes distinctes des configurations et des traces. Même si les résultats sont décevants, publier les deux bras.
3. Valoriser les positions résiduelles à la dernière clôture sans créer de liquidation fictive. Publier réalisé, latent, réservations et limites en attente. Calculer le PF sur les seules clôtures nettes ; le script descriptif actuel, limité aux fins à plat, ne suffit pas pour ce cas.
4. Aucun changement de stratégie active ou de risque ; les états `failed` et `halted` exigent toujours `RESET`.

## Vérification requise

- V1 : bornes UTC, 200 + 4 608, retard de collecte, trou, doublon, archive contaminée ou contrôle incompatible.
- V2 : parité complète, répétition et exclusion de breakout dans les deux moteurs ; témoin P1.1 inchangé.
- V3 : fin à plat, position longue ou courte ouverte, limite non réglée, frais non doublés, PF sans perte, clôture nulle.
- V4 : 29/30 clôtures, égalité de PnL, drawdown égal ou supérieur, PF à 1,15, Sharpe nul, aucun effet sur l’agent.

## Amendement 2026-12-19 — P1.6a, déclenchement facultatif

Sous réserve d’approbation humaine du [planificateur local](paper-holdout-schedule.md), permettre aussi le déclenchement automatique du collecteur dédié après clôture et sa relecture hors ligne. Cette exception concerne uniquement le déclenchement de la capture : aucune installation implicite, aucun changement de fenêtre, de preuve, de comparaison ou de règle de verdict. Le rejeu reste manuel.

## Amendement 2026-12-28 — P2.1z10, journée anticipée

Sous réserve de validation humaine, accepter la coïncidence temporelle des seules lectures publiques du [pilote opérationnel EARLY](paper-stop-autonomous-early.md) avec cette fenêtre. Il ne participe pas à la comparaison. Les deux bras, la capture et les seuils restent figés. Ni lecture ou complément de l’archive, ni restitution économique avant gel du verdict, ni réutilisation pour la recherche. Un écart bloque EARLY, pas le collecteur.
