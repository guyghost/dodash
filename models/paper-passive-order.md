# Ordres limites en simulation et en rejeu

**Proposition du 13 décembre 2026 à valider. Non implémentée et non activée.**
Elle complète [la politique paper](paper-signal-policy.md) pour les ordres
`LIMIT_PASSIVE` du portefeuille paper. Les ordres réels, le moteur d’exécution
au marché et les campagnes historiques restent inchangés.

## Écart observé

Sur les 37 limites de la session du 13 décembre (`analyse-paper-session-2026-12-13.md`),
trois n’ont jamais atteint leur prix pendant la bougie suivante. Le moteur
paper les a confirmées dès la décision. Le rejeu les aurait laissées expirer.
Les trois écarts concernent deux positions. La trajectoire après une expiration
doit être recalculée depuis la décision suivante.

## Contrat commun proposé

Soit T la clôture de la bougie de décision et D sa durée. La simulation
pose une limite à T, valable uniquement sur [T, T + D[. Elle tient compte du
décalage de l’alarme dans les diagnostics. Le modèle OHLC ne peut garantir
ni le rang dans le carnet ni la liquidité après l’alarme.

```ts
type ExecutionCandle =
  | { kind: "MISSING" }
  | { kind: "AMBIGUOUS" }
  | { kind: "UNIQUE"; candle: PaperPolicyCandle & { productId: string; intervalMs: number } }

type PassiveResolution =
  | { kind: "WAIT" }
  | { kind: "FILL"; price: number; effectiveAt: number }
  | { kind: "EXPIRE"; reason: "LIMIT_NOT_CROSSED" }
  | { kind: "FAIL"; reason: "INVALID_LIMIT_PRICE" | "MISSING_EXECUTION_CANDLE" | "INVALID_EXECUTION_CANDLE" }

declare function resolvePassiveOrder(
  order: { productId: string; side: "BUY" | "SELL"; limitPrice: number; decisionClose: number; intervalMs: number },
  observation: ExecutionCandle,
  observedAt: number,
): PassiveResolution
```

Les temps sont des entiers sûrs en millisecondes UTC. D est la durée de
la bougie, strictement positive, indépendante de la fréquence des alarmes.
Avant T + D, la résolution retourne `WAIT` sans lire les OHLC. Dès T + D,
même en cas de réveil tardif, elle exige le même produit, `start === T`,
`intervalMs === D` et des prix finis, positifs, avec open et close compris
entre low et high. Sur `MISSING`, le résolveur signale `MISSING_EXECUTION_CANDLE`.
L’acteur épuise les reprises marché bornées avant de conclure à l’échec.
Plusieurs candidats au même créneau ou une bougie incohérente donnent
`INVALID_EXECUTION_CANDLE`. La relivraison
du même événement déjà traité est sans effet (PP1).

Après validation, `evaluatePaperPassiveLimitFill` exige une limite positive
finie et applique `low <= limitPrice` pour BUY, `high >= limitPrice` pour SELL.
Même si toute la bougie est sous une limite d’achat ou au-dessus d’une limite
de vente, le prix retenu reste la limite, sans amélioration supposée.

Le règlement est horodaté à T + D. Une nouvelle position prend
`enteredAt = T + D`. Une réduction partielle conserve l’ancre initiale.
Aucune mèche de la bougie de règlement ne peut déclencher une
protection sur une position qui vient de s’ouvrir. Le cours de clôture
reste éligible. La première bougie suivante est entièrement éligible
(INV-AR12, INV-PSP2).

## Événements et effets

Un acteur XState par produit porte l’intention persistée et son identifiant.
Il ne peut y avoir qu’une limite en attente par produit. La simulation et le
rejeu alimentent le même acteur.

### Intégration proposée à `tradingCycleMachine`

Dans `submittingOrder`, persister ensemble la réservation et les faits de
l’intention (identifiants du cycle et de l’ordre, produit, T, D, limite,
côté, quantité, motif et coûts). Le nouvel événement `LIMIT_ACCEPTED`
atteste cette écriture unique. Le cycle d’origine passe à
`persisting` avec l’issue proposée `ORDER_PENDING`, puis à `scheduling` et
`waiting`. La limite reste sous la responsabilité de l’acteur persistant,
sans RPC en vol. Le parent ne déclare aucune exécution à ce stade.

Au prochain `ALARM_FIRED`, intercaler la résolution après la lecture marché
et avant les indicateurs, y compris si la bougie de décision courante est
dupliquée ou périmée. Seule la bougie attendue règle l’ordre. `WAIT` replanifie
sans nouvelle décision pour ce produit. Une issue durable clôt le cycle
d’origine par son identifiant avec `ORDER_CONFIRMED`, `ORDER_EXPIRED` (proposé)
ou `CANCELLED`. Le cycle courant reprend ensuite les gardes
habituelles de fraîcheur et de déduplication sur le solde actualisé.
Un règlement incertain interdit toute nouvelle allocation du produit.

### Transitions de l’acteur

Dans `pending`, appliquer les contrôles autorisés, puis valider la bougie,
puis arbitrer le stop existant avant de tester la limite.

| État | Événement et condition | Suite et effet |
| --- | --- | --- |
| idle | LIMIT_ACCEPTED après risque, contrôle de prix et persistance | pending, prendre en charge l’intention et sa réservation à partir du journal |
| pending | CANDLE_OBSERVED avant T + D | pending, aucune écriture de solde |
| pending | STOP_REQUESTED ou KILL_SWITCH_ENGAGED avec canControl, ou PERMISSION_REVOKED | cancelled, libérer la réservation sans transaction de marché |
| pending | CANDLE_OBSERVED à échéance, position existante et stop atteint sur la protection antérieure | cancelled, annuler la limite de sortie et journaliser atomiquement une unique réduction MARKET à exécuter (PP4) |
| pending | CANDLE_OBSERVED à échéance, sans stop prioritaire, limite touchée | settling, demander une confirmation SQLite conditionnelle |
| pending | CANDLE_OBSERVED à échéance, sans stop prioritaire, limite non touchée | expired, libérer la réservation sans frais ni mouvement du portefeuille |
| pending | Données manquantes après les reprises marché, ou incohérentes | failed, suspendre les nouvelles entrées et conserver la preuve |
| settling | OUTCOME_UNKNOWN ou redémarrage | reconciling, relire la même intention sans la soumettre de nouveau |
| settling ou reconciling | FILL_CONFIRMED avec preuve valide | filled, enregistrer le solde absolu et la protection avant toute nouvelle décision |
| reconciling | RECONCILIATION_FAILED après épuisement des reprises | failed, désarmer le produit en conservant le dernier solde certain |
| failed | RECOVERY_CONFIRMED avec preuve de rapprochement | idle, restaurer le solde certain sans recréer le capital initial |

Les états filled, expired et cancelled terminent l’acteur après persistance.
Une réduction protectrice utilise un identifiant dérivé de l’intention
annulée et emprunte le chemin marché existant avant toute nouvelle
allocation. Elle reste soumise aux permissions et au coupe-circuit.
Une commande sans `canControl` ne change pas l’état. Pendant le règlement,
un arrêt autorisé ou une révocation bloque les nouvelles intentions et
attend le rapprochement. Une confirmation journalisée prime sur une annulation
tardive. Le `/reset` du portefeuille est refusé tant qu’une issue est
incertaine. Il conserve son effet distinct de réinitialisation auditée.

## Invariants à amender avant implémentation

- [INV-PSP8 et INV-PSP9](paper-signal-policy.md) doivent couvrir les deux
  moteurs sous la nouvelle convention. Pour une bougie valide et une limite
  valide sans stop prioritaire, seule une limite BUY sous le bas ou SELL
  au-dessus du haut expire. La formulation actuelle de PSP9 exclut aussi
  les gaps favorables et contredit le test directionnel de PSP8.
- [INV-P1](multi-product-portfolio.md) doit compter le surcroît d’exposition
  réservé une fois par intention dans le plafond consolidé. Une réduction
  en attente ne libère aucune capacité avant confirmation. [INV-AR10](agent-runtime.md)
  doit protéger le cycle parent de toute purge tant que l’ordre est en attente
  ou en rapprochement.
- [INV-B2](paper-book-durability.md) doit conditionner la remise à zéro
  explicite à l’absence de règlement incertain. La reprise de l’acteur
  par `RECOVERY_CONFIRMED` ne déclenche jamais cette remise à zéro.

## Invariants et essais d’acceptation

1. **PP1.** Une seule issue par identifiant et créneau, y compris après
   livraison en double ou interruption avant la sauvegarde du solde.
2. **PP2.** Une limite expirée laisse intacts cash, quantité, frais, protection
   et délai de réentrée. Rejouer les deux cas XRP et le cas SOL séparément.
3. **PP3.** Aucune décision ne lit la bougie suivante avant sa clôture.
   Tester T + D − 1, T + D, une alarme tardive, une bougie absente, décalée,
   dupliquée, d’une autre durée ou d’un autre produit et les deux gaps favorables.
4. **PP4.** Un stop existant reste prioritaire sur une limite de sortie
   concurrente en cas de double contact ambigu. Annuler la limite avant
   l’unique réduction au marché et conserver les coûts taker. Tester long et short.
5. **PP5.** L’horloge de protection ne dépend ni de la latence ni du redémarrage.
   Le cas BTC du 11 décembre à 12 h 20, heure de Paris, doit donner le même
   verdict sur mèche dans les deux moteurs, à protection identique.
6. **PP6.** Les campagnes signalent explicitement leur convention d’exécution.
   Une campagne existante conserve sa convention jusqu’à une nouvelle activation.
   Comparer à chaque clôture les ordres, refus, échéances, réservations, soldes et
   protections des deux moteurs sur le même flux enregistré.
