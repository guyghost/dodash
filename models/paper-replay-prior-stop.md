# P0.6e — Stop prioritaire dans le rejeu miroir paper

Statut : normatif (2026-12-19). Diagnostic local uniquement. Références : [ordre passif](paper-passive-order.md), [risque UTC](paper-replay-daily-risk.md), [PP6](paper-replay-parity.md).

## Constat

Le [rejeu P0.6d](../docs/analysis/paper-replay-daily-risk-2026-12-19.md) laisse 22 lignes `SIGNAL` sur 19 196 dans chaque périmètre. Toutes portent une annulation `PRIOR_STOP`. L’agent traite la réduction du parent avant les stratégies. Le rejeu annule la limite puis recalcule les indicateurs, les signaux et une sortie ordinaire. Même PnL ne signifie pas même parcours.

## Résolution pure

`resolvePaperReplayPriorStop({ mode, resolution, parent, positionQuantity }) → EVALUATE | REDUCE(intent) | INVALID_PRIOR_STOP`. `resolution` est la résolution passive effective du moteur, ou `null`, jamais une ligne de rapport. Le mode par défaut `EVALUATE_ALWAYS` conserve le chemin historique. `STOP_FIRST` exige `PAPER_WAKE`, `SETTLEMENT_CLOSE`, `PREVIOUS_MARK` et une déclaration identique dans le manifeste. Combinaison invalide : `INVALID_BACKTEST_CONFIG` avant tout pas.

- `PASSIVE_RESOLVED` : sans `CANCEL/PRIOR_STOP` en mode miroir, continuer normalement (y compris expiration, fill et stop ordinaire sans limite). Sinon annuler le parent une fois, libérer sa réservation et émettre `PRIOR_STOP_REQUIRED` avant l’évaluation. Exiger un parent unique du produit, un stop cohérent avec le côté détenu et une quantité finie non nulle. Sinon échec fermé `INVALID_PRIOR_STOP`, jamais de repli sur les stratégies.
- `PRIOR_STOP_REQUIRED` : reproduire la transition existante vers `checkingRisk` de la [machine mère](trading-cycle.machine.ts). Dériver du parent une intention MARKET distincte, déterministe, liée au parent, sans limite, opposée à la position, de taille `abs(positionQuantity)`. Aucun signal synthétique, allocation ou recalcul de protection préalable.
- `RISK_REJECTED` : conserver position et protection, tracer le refus, aucune autre proposition. `RISK_APPROVED` : soumettre au courtier miroir une seule fois après les contrôles applicables ; publier le résultat réel, sans supposer le succès. Publication UTC et synchronisation des poches dans les deux cas. Aucun nouvel état durable ; pas de relance automatique de `failed` ou `halted` sans `RESET`.

## Invariants

1. **PS1 — Causalité.** La machine passive tranche le double contact avant le fill. Ni la trace agent ni les résultats futurs ne pilotent le rejeu. Un ordre annulé ne produit ni fill ni frais.
2. **PS2 — Évaluation.** En réduction, ne pas consommer de snapshot courant, même précalculé, ni appeler les stratégies. Signaux bruts vides par construction. Préserver `previousIndicators` jusqu’à la prochaine évaluation normale, sans retirer la bougie de l’historique. Ne pas modifier le comparateur pour ignorer `SIGNAL`.
3. **PS3 — Leader.** En portefeuille, ne pas exposer aux suiveurs un snapshot BTC non produit par le cycle. Vérifier les conditions de `selectPaperLeaderIndicators` (notamment cycle, issue et date) à partir du rejeu seul ; pas de report antidaté. En individuel conserver la série externe commune. Isoler toute autre divergence de leader, ne pas la masquer.
4. **PS4 — Risque.** Conserver fraîcheur, prix, contrôles individuels et consolidés, réduction sans inversion, coûts et heure MARKET, puis publier exactement une ligne par clé, y compris en cas de refus. Aucun changement agent, seuil, campagne ou stratégie.

## Vérification requise

- **V1 / PS1** : long et short, double contact, limite expirée ou remplie, stop sans parent passif, parent incohérent, mode incompatible ; témoins historiques inchangés.
- **V2 / PS2** : espions ou sentinelles qui échouent si l’évaluation a lieu ; au pas suivant vérifier l’identité du dernier snapshot évalué et la fenêtre de prix. Un signal parasite doit toujours faire diverger le comparateur.
- **V3 / PS3** : stop BTC puis suiveur sur la même clôture, reprise au cycle suivant, BTC en attente et contrôle individuel. Distinguer indisponibilité du leader et signal `HOLD`.
- **V4 / PS4** : réduction acceptée et refusée, prix périmé, tentative d’inversion, plafond consolidé, minuit, dernière bougie, redémarrage sans doublon ; contrôler réservation, protection, règlement et frais.
- **P0.6f** : rejouer chaque périmètre deux fois avec reprise, vérifier les empreintes des quatre témoins P0.6d, publier les preuves du nouveau mode séparément. PP6 exige les deux `MATCH`, la couverture PA1–PA5 et les scénarios ci-dessus. Sinon publier la première différence ou lacune. Aucun passage automatique à P1.
