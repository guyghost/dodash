# P1.7 — Trois campagnes paper synchronisées et isolées

Statut : normatif (2026-12-19). Première phase P1.7a limitée à la simulation locale. Aucun démarrage en continu.

## Constat

Le [rejeu ABC](paper-abc-holdout.md) utilise des interceptions Vitest pour [le filtre](paper-short-entry.md) et le suivi ATR. Le [manifeste](paper-abc-holdout.json) ne configure pas trois agents. Copier la campagne actuelle ne suffit ni à appliquer les variantes ni à synchroniser les quatre actifs. Observer les prix de janvier via un tableau de bord comparatif compromettrait l’indépendance de l’étude.

## Résolution pure

`resolvePaperAbcBatch({runId, mode, expectedClose, snapshot, receipts, previous}) → WAIT | APPLY | DUPLICATE | COMMIT | HALT | FAIL`. P1.7a n’accepte que `SYNTHETIC_LOCAL`, transport et broker simulés, données synthétiques ou archive descriptive de décembre. Aucune conversion d’une simulation en campagne. Un futur P1.7b exige une revue distincte, une nouvelle fenêtre dont même l’échauffement commence après P1.6, et un lancement explicitement autorisé.

Machine XState coordinatrice et trois acteurs indépendants. Les calculs de trading restent dans les modèles existants. Les acteurs ne publient rien directement.

- `BEGIN_LOCAL_SIMULATION` : `idle → checking`. `PREFLIGHT_OK` → `waiting` si mode, versions, empreintes, trois identités distinctes, livres à plat et 200 bougies d’échauffement par actif sont vérifiés ; sinon `PREFLIGHT_FAILED → failed`.
- `BATCH_RECEIVED` : même clé et même empreinte déjà validée → `DUPLICATE` sans effet. Lot futur non clos → `WAIT`. Trou, révision, activité hors périmètre, collision de clés ou ordre temporel incompatible → `halted`. Seul le prochain lot clos complet BTC, ETH, SOL, XRP en cinq minutes → `applying`. Distribuer la même vue immuable aux trois bras. Aucun accès aux bougies suivantes.
- `ARM_STAGED` : une réponse par bras pour le même run, la même clôture et la même empreinte, liée à sa propre révision précédente et à ses paramètres. Tant qu’une réponse manque, aucune avance ni publication. Divergence d’identité ou d’intégrité → `halted`. `ARM_FAILED` ou `BATCH_TIMEOUT` → `failed`. Un refus de risque normal reste une décision du bras, pas une panne globale.
- `BATCH_READY` : trois reçus cohérents → `committing`. En une transaction SQLite locale, comparer les révisions puis inscrire lot, décisions, opérations, états et curseur commun. `COMMIT_OK → waiting`. `COMMIT_UNKNOWN → recovering` ; `RECOVER` au redémarrage relit le dernier lot validé. Transaction entièrement présente → reprendre après elle ; absente → repartir des trois derniers états durables sans réutiliser de mutation en mémoire. Preuve partielle ou conflit → `halted`. Pas de retry aveugle.
- `STOP` bloque tout nouveau lot, abandonne les préparations non engagées et réconcilie d’abord une transaction incertaine, puis `halted`. `WINDOW_ENDED → ended` après la dernière transaction. Pas de liquidation inventée. `failed` et `halted` exigent `RESET` explicite vers `idle`, jamais de réécriture de l’historique ; reprise sous contrôle des preuves.

## Invariants

1. A est un témoin neuf, jamais l’agent actif. B et C appliquent seulement le veto SHORT breakout seul, C seul active `atrAdaptiveTrailing`. Aucun `atrAdaptiveMode`, sortie temporelle, break-even, adaptation par actif ni réglage d’après janvier. Ne pas exposer ces options dans le runtime actif. Interceptions Vitest admises comme oracle de test, pas comme mécanisme de campagne.
2. Clé de stockage `(runId, arm, productId)` complétée par la clé métier de chaque opération. Seul le lot de marché est partagé. Chaque bras dispose de quatre poches de 10 000 USD, de ses propres réservations, ordres, exécutions, protections, états des stratégies, coûts et limites de portefeuille. Aucun transfert entre bras. Respecter l’ordre A0, les règlements différés et la priorité des stops.
3. Chaque lot produit douze décisions traçables. Aucune statistique comparative sur des curseurs différents. Valoriser le latent et les ordres en attente sans double frais. Journal local dédié, zéro identifiant d’exchange, zéro endpoint d’ordre ou d’administration, aucune écriture dans P1.1b, P1.6 ou le stockage d’un agent existant.
4. P1.7a vérifie d’abord le coordinateur avec acteurs factices puis la fidélité sur archive avant tout projet de fonctionnement continu. Ne jamais présenter des reçus synthétiques comme des performances de trading.

## Vérification requise

- V1 : refus du mode réel, absence de bras, permutation des configurations, isolation des soldes, des limites et des identifiants.
- V2 : mêmes clôtures, barrière à trois, acteur retardé, doublon, trou, bougie révisée, données futures et refus de risque local.
- V3 : crash avant/après transaction, reprise, curseur incohérent, arrêt en cours de commit, `RESET` et absence de double exécution.
- V4 : comparer à l’oracle historique A/B/C, y compris règlements, veto, protection ATR, PnL et traces économiques par actif ; rejouer deux fois. Aucun accès réseau ou activation.

## Amendement 2026-12-19 — extension expérimentale

P1.7b désigne désormais le rejeu économique hors ligne ; le lancement continu est reporté en P1.7c, avec toutes les exigences de revue, d’autorisation et de séparation temporelle. Conserver le journal synthétique intact. Voir le [protocole](paper-abc-economic.md).
