# P1.3a — Limites P7 synchronisées en rejeu paper

Statut : normatif (2026-12-19). Proposition locale uniquement ; ne modifie ni [TARGET_EXPOSURE](target-exposure.md), ni l’admission des configurations existantes.

## Constat

L’[audit B2](../docs/analysis/p7-limits-and-exits-2026-12-19.md) relève huit achats sur des journées à −2 500 USD ou moins avant ordres. Les expositions et pertes consolidées publiées ne constituent pas un instantané synchronisé. Les plafonds fixes de 10 000 USD bloqueraient des achats financés par les gains. Comparer un seul candidat à B2 sur les quatre actifs, sans ajuster les paramètres après observation.

## Résolution pure

`resolveP7PaperLimits({closeAt, products, marks, proposedBuy, committed, killSwitch}) → ALLOW | KILL_SWITCH | INVALID_SNAPSHOT | LOCAL_EQUITY_LIMIT | GROSS_EQUITY_LIMIT | CONSOLIDATED_DAILY_LOSS_LIMIT`. Diagnostic de rejeu, pas une permission de marché. Entrées : identités et prix de deux clôtures UTC contiguës, quantités et cash avant décision, notionnel et coûts proposés, règlements déjà comptés à cette clôture.

- `DAY_OPENED` : exiger BTC, ETH, SOL, XRP, une seule contribution chacun. Figer avant tout ordre `pnl = Σ q × (close − previousClose)` et l’équité de chaque poche `cash + q × close`. Un instantané manquant, périmé, dupliqué, non fini, à prix ou équité non positifs, quantité ou cash négatifs interdit toute augmentation. Ne pas extrapoler à partir de la veille. Une archive incomplète invalide la comparaison.
- `BUY_PROPOSED` : après les contrôles individuels B2, priorité au kill switch, puis à l’intégrité. Refuser si `pnl − coûts déjà engagés ≤ −2 500 USD` (seuil de stress commun, pas une recommandation de production). Refuser si le débit total excède le cash disponible ou si la position locale ou l’exposition brute projetée dépasse respectivement 100 % de l’équité locale ou consolidée après frais et glissement. Utiliser les prix de clôture pour les positions, les débits du broker pour le cash. Aucune découpe, aucun emprunt entre poches.
- `FILL_COMMITTED` : actualiser une fois le livre et les coûts de la journée ; aucune double comptabilisation du PnL. Ordre fixe BTC, ETH, SOL, XRP. `BUY_REJECTED` ne change ni cash ni quantité. `DAY_CLOSED` publie les mesures puis abandonne l’instantané. Une réduction long-only prouvée conserve le chemin de risque existant, même en perte, jamais de vente au-delà de la quantité ni de contournement du kill switch.

## Invariants

1. Réutiliser `planTargetExposure`, `targetExposureRiskGate`, `checkRisk` et le broker paper, sans modifier les montants proposés. Deux livres indépendants depuis 4 × 10 000 USD, mêmes 240 bougies, mêmes coûts. Aucune lecture future.
2. B2 témoin inchangé. Le candidat seul reçoit le contrôle supplémentaire. Aucune modification des JSON de démarrage, du validateur, du collecteur prospectif, de la politique perp ou des états persistants `failed` et `halted` (toujours `RESET`). Aucun ordre externe.
3. Publier les deux résultats, refus par code et première différence, PnL, frais, recul maximal, exposition et pires variations journalières. Pas de promotion automatique. L’intégration runtime nécessiterait une revue distincte de la synchronisation et de la reprise XState.

## Vérification requise

- V1 : permutation des marques, actif absent/doublé, date décalée, prix invalide, ordre de la première poche évalué avec les quatre pertes.
- V2 : égalité et voisinage du seuil, coûts d’un premier ordre, remise à zéro le jour suivant, cash et plafonds après coûts, vente réductrice, inversion et kill switch.
- V3 : B2 reproduit à 647 ordres et 90 851,16 USD ; deux répétitions identiques des deux bras, candidats indépendants après le premier refus, aucune modification A0, P7 shadow ou perp.
