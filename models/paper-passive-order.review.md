# Revue technique des ordres limites en simulation

13 décembre 2026 · [Proposition](paper-passive-order.md) à valider, non activée.
Relecture statique du modèle. Aucune approbation humaine ni vérification
d’exécution de la proposition.

## Points clarifiés

Le contrat distingue une bougie absente, ambiguë ou unique et vérifie
produit, durée et horodatage. L’expiration suit le sens de l’ordre, y compris
en cas de gap favorable. L’acteur arbitre le stop antérieur avant la limite.
Une reprise après rapprochement préserve le capital et reste distincte
du `/reset` audité du portefeuille.

## Conditions avant activation

- Amender INV-PSP8/9, INV-P1, INV-AR10 et INV-B2. Faire valider la convention
  par campagne et son comportement à la reprise.
- Étendre [les événements et issues](trading-cycle.types.ts) et
  [la machine mère](trading-cycle.machine.ts). Aujourd’hui, `submittingOrder`
  ne reçoit pas `LIMIT_ACCEPTED` et une donnée fraîche conduit directement
  aux indicateurs. Vérifier la propagation des nouvelles issues au stockage,
  à la télémétrie et à la lecture du tableau de bord.
- Éprouver PP1 à PP6 sur un flux commun. Inclure une panne entre confirmation
  et sauvegarde du solde, une annulation concurrente, une révocation et une
  réduction protectrice relivrée. Vérifier les réservations entre produits
  et l’absence de double exécution après redémarrage.
