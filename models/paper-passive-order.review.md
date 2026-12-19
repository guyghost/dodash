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

## Conditions avant activation dans l'agent

- Étendre INV-PSP8/9 au runtime et amender INV-P1, INV-AR10 et INV-B2. Faire valider la convention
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

## Revue de l'amendement du 2026-12-19 — P0.4

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** (avis technique, validation humaine préalable ; aucun déploiement).

- **Pureté et périmètre.** Le résolveur et son acteur XState existent pour le rejeu. P0.4a ajoute admission, réservation et vérification déterministes et orchestre les effets durables sans dupliquer les inégalités OHLC. P0.4b branche l’agent uniquement après réussite des tests du premier lot. Le broker partagé ne reçoit aucune responsabilité de planification. Le choix est figé par campagne, `IMMEDIATE` par défaut, pas de changement P7/live/perp.
- **PR1–PR2.** Accepter n’est pas exécuter. `ORDER_PENDING` n’écrit aucun `completed_at` terminal. La reprise doit distinguer une simple intention d’une attente acceptée. La garde historique `executedAt === triggeredAt` de `paper-order-store.ts` reste stricte hors cas différé ; le nouveau chemin a sa propre preuve T+D. Une donnée de règlement ancienne ne rend pas la décision courante admissible.
- **PR3–PR4.** L’autorité sur le solde demeure la transaction SQLite. Ne jamais publier la libération de réservation avant confirmation durable. La réduction après stop est une intention distincte, non une seconde issue de la limite. En cas de panne, le rapprochement est obligatoire ; un événement de récupération seul ne sort pas de `failed` ou `halted`. Vérifier les trois fenêtres de panne : admission, confirmation, réhydratation du livre.
- **PR5.** Modifier ensemble la machine mère, le modèle Lean et ses vecteurs, les deux stockages, les lecteurs PnL, la télémétrie, les schémas de preuve et les tests. Le coût d’une intégration partielle serait une fausse expiration, un double comptage ou une réécriture de l’historique. Tests des conventions en parallèle et refus des combinaisons incompatibles requis.
- **Limites et sortie.** La traversée OHLC ne démontre ni liquidité ni rang dans le carnet. Une différence de prix MARKET ou de risque doit rester visible dans PP6. Pas de conclusion de rentabilité corrigée, d’activation de campagne ou de lancement du troisième agent sur cette revue. Une décision distincte est requise après P0.5.
