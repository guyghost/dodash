# Revue technique des ordres limites en simulation

13 décembre 2026 · [Modèle](paper-passive-order.md) revu pour le rejeu
mono-produit sur option. L'activation dans l'agent reste à étudier.

La première sous-bougie ne suffit pas à conclure à l'expiration. La
résolution attend la clôture primaire et conserve le stop connu avant
la bougie. Le plafonnement spot utilise le prix limite et les frais maker
sans glissement. La confirmation doit correspondre à l'intention figée.
Une réduction partielle conserve la protection. Les identifiants de campagne
et les résultats sans option restent inchangés.

Le calcul actuel du funding débite la position après la décision. Il pourrait
facturer une bougie entière à une position ouverte à sa clôture. Ce lot
refuse donc le funding et les brackets concurrents dans la nouvelle convention.
Les tests doivent couvrir le contact tardif, le double contact long et short,
le refus de preuve discordante et la dernière limite sans bougie suivante.
L'allocateur générique peut basculer au marché sur un carnet invalide.
Le rejeu exige donc un demi-spread valide et vérifie le type obtenu.
Un achat réduit pour couvrir les frais maker serait compté à tort comme
un rejet du risque si son notionnel avant plafonnement servait de référence.
Utiliser le montant plafonné pour les diagnostics et vérifier séparément
les nombres de rejets et d'abandons.
Une vente à découvert allouée pour 1 000 USD avec un demi-spread de 20 pb
peut engager 1 002 USD. Vérifier le risque au prix le plus élevé des deux.
Des frais non finis ne doivent pas transformer une erreur de configuration
en simple absence de transaction.

## Points clarifiés

Le contrat distingue une bougie absente, ambiguë ou unique et vérifie
produit, durée et horodatage. L’expiration suit le sens de l’ordre, y compris
en cas de gap favorable. L’acteur arbitre le stop antérieur avant la limite.
Une reprise après rapprochement préserve le capital et reste distincte
du `/reset` audité du portefeuille.

## Revue des réservations durables

La somme des projections ne suffit pas après un réveil qui rapporte les
positions réelles. Un plancher par produit évite à la fois la perte de
la réservation et son double comptage. Tester le cumul non fini, même
pour une réduction, et le contournement de l'admission par une sortie
TARGET_EXPOSURE. Une machine arrêtée peut encore porter une ancienne
approbation. Vérifier son état avant de lire la décision.

Une jointure interne masquerait les preuves orphelines. Contrôler les deux
sens, la dernière clôture, le risque approuvé et l'identité de l'ordre.
Une seconde observation contradictoire après contact ne doit jamais
libérer la réservation. Figer le premier verdict à échéance et éprouver
le rollback sur une écriture partielle. Vérifier aussi la purge, le
redémarrage sans session mémoire et les commandes pendant une attente.

## Conditions avant activation dans l'agent

- Étendre INV-PSP8/9 au runtime et vérifier INV-P1, INV-AR10 et INV-B2 de bout en bout. Faire valider la convention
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
