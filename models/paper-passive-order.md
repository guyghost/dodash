# Ordres limites en simulation et en rejeu

**13 décembre 2026. Le premier lot couvre le rejeu mono-produit sur option.
L'intégration de l'agent persistant reste une proposition.**
Ce modèle complète [la politique paper](paper-signal-policy.md) pour les ordres
`LIMIT_PASSIVE` du portefeuille paper. Les ordres réels, le moteur d’exécution
au marché et les campagnes historiques restent inchangés.

## Écart observé

Sur les 37 limites de la session du 13 décembre (`analyse-paper-session-2026-12-13.md`),
trois n’ont jamais atteint leur prix pendant la bougie suivante. Le moteur
paper les a confirmées dès la décision. Le rejeu les aurait laissées expirer.
Les trois écarts concernent deux positions. La trajectoire après une expiration
doit être recalculée depuis la décision suivante.

## Contrat de résolution

Soit T la clôture de la bougie de décision et D sa durée. La simulation
pose une limite à T, valable uniquement sur [T, T + D[. Elle tient compte du
décalage de l’alarme dans les diagnostics. Le modèle OHLC ne peut garantir
ni le rang dans le carnet ni la liquidité après l’alarme.

```ts
type PassiveObservation =
  | { kind: "MISSING" }
  | { kind: "AMBIGUOUS" }
  | { kind: "UNIQUE"; candle: PaperPolicyCandle & { productId: string; intervalMs: number } }

type PassiveResolution =
  | { kind: "WAIT" }
  | { kind: "FILL"; price: number; effectiveAt: number }
  | { kind: "EXPIRE"; reason: "LIMIT_NOT_CROSSED" }
  | { kind: "CANCEL"; reason: "PRIOR_STOP" }
  | { kind: "FAIL"; reason: "INVALID_LIMIT_PRICE" | "MISSING_EXECUTION_CANDLE"
      | "INVALID_EXECUTION_CANDLE" | "INVALID_ORDER" | "INVALID_TIME" }

declare function resolvePassiveOrder(
  order: PassiveOrder,
  observation: PassiveObservation,
  observedAt: number,
): PassiveResolution
```

Une intention `PassiveOrder` fige `clientOrderId`, `productId`, `side`,
`quantity`, `limitPrice`, `decisionClose` (T), `intervalMs` (D) et
`priorStop` (nul si à plat, sinon côté LONG ou SHORT et prix du stop à T).
Elle exige deux identifiants non vides, un sens BUY ou SELL, une quantité,
une limite et un éventuel stop finis strictement positifs. Les temps sont
des entiers sûrs non négatifs en millisecondes UTC, y compris T + D. D est la durée de
la bougie, strictement positive, indépendante de la fréquence des alarmes.
Avant T + D, la résolution retourne `WAIT` sans lire les OHLC. Dès T + D,
même en cas de réveil tardif, elle exige le même produit, `start === T`,
`intervalMs === D` et des prix finis, positifs, avec open et close compris
entre low et high. Sur `MISSING`, le résolveur signale `MISSING_EXECUTION_CANDLE`.
Le rejeu échoue immédiatement. Les reprises marché bornées sont réservées
au futur acteur persistant.
Plusieurs candidats au même créneau ou une bougie incohérente donnent
`INVALID_EXECUTION_CANDLE`. La relivraison
du même événement déjà traité est sans effet (PP1).

Après validation, si le stop antérieur est touché (LONG avec low ≤ stop,
SHORT avec high ≥ stop), la limite est annulée, même en cas de double
contact. Sinon `evaluatePaperPassiveLimitFill` exige une limite positive
finie et applique `low <= limitPrice` pour BUY, `high >= limitPrice` pour SELL.
Même si toute la bougie est sous une limite d’achat ou au-dessus d’une limite
de vente, le prix retenu reste la limite, sans amélioration supposée.

Le règlement est horodaté à T + D. Une nouvelle position prend
`enteredAt = T + D`, comme un renfort ou une inversion. Une réduction
partielle conserve la protection et l’ancre initiales.
Aucune mèche de la bougie de règlement ne peut déclencher une
protection sur une position qui vient de s’ouvrir. Le cours de clôture
reste éligible. La première bougie suivante est entièrement éligible
(INV-AR12, INV-PSP2).

## Acteur XState du rejeu mono-produit

Seul `paperSignalPolicy.passiveExecution = "NEXT_PRIMARY_CLOSE"` avec la
politique activée et `executionStyle = "LIMIT_PASSIVE"` sélectionne ce chemin.
Refuser une convention inconnue, une configuration incompatible, une seconde
politique `protectiveExit` active ou une série `fundingRates`. Le rejeu
historique reste inchangé en l'absence de l'option. Le demi-spread synthétique
doit être fini et appartenir à [0, 10 000[ points de base. Si le carnet ne
permet pas de placer une limite, refuser la substitution par un ordre marché.
Valider frais maker, frais taker et glissement sur le même intervalle avant
tout plafonnement. Le risque évalue la limite au maximum entre le cours de
clôture et le prix limite. L'allocation et ses diagnostics gardent le cours
de clôture comme unité de comparaison.

| État | Événement ou garde | Destination et effet |
| --- | --- | --- |
| création | Une intention approuvée par le risque, quantité spot plafonnée au prix limite frais maker compris | pending, figer une seule intention pour le produit |
| pending | CANDLE_OBSERVED | Évaluer une fois le contrat pur. WAIT reste en attente, FAIL mène à failed et invalide le rejeu |
| pending | EXPIRE ou CANCEL | expired ou cancelled, sans écriture de solde. Pour PRIOR_STOP la politique paper réévalue le stop antérieur avant toute autre allocation et soumet la réduction au risque par le chemin MARKET habituel |
| pending | FILL | settling, demander une seule exécution au broker synchrone au prix limite à T + D |
| settling | FILL_CONFIRMED avec identifiant, prix, quantité et date conformes | filled, appliquer une seule fois le nouveau portefeuille |
| settling | Preuve discordante ou rejet du broker | failed avec INVALID_FILL_PROOF ou BROKER_REJECTED, invalider le rejeu |

Les états terminaux ignorent les relivraisons. Une dernière décision sans
bougie suivante reste en attente sans exécution ni expiration fictive.
Le résultat `passiveExecution` indique la convention et une ligne par intention
avec son identifiant, la clôture de décision et l'issue FILLED, EXPIRED,
CANCELLED ou PENDING. La courbe et l'évaluation du risque utilisent l'heure
de clôture dans cette convention. La résolution se fait après les sous-bougies
validées, à partir de la seule bougie primaire complète, avant les indicateurs.
Les ordres MARKET restent exécutés à l'ouverture suivante.
Une réduction protectrice peut être refusée par le risque ou rester sans
exécution si le jeu de données s'arrête avant l'ouverture suivante.

## Extension proposée pour le runtime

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

## Invariants avant activation du runtime

- [INV-PSP8 et INV-PSP9](paper-signal-policy.md) s'appliquent au rejeu.
  Leur extension au runtime exige les garanties ci-dessous.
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

## Amendement 2026-12-19 — P0.4, règlement différé dans l’agent paper

Statut : normatif (2026-12-19). Implémentation locale sur option ; aucune activation distante. Les règles ci-dessous précisent et, en cas de conflit, remplacent l’extension proposée du 13 décembre, pas le rejeu historique.

### Constat et périmètre

[Archive du 13 décembre](../docs/analysis/paper-execution-audit-2026-12-19.md) : 37 limites confirmées avant T+D, trois non-contacts, dont une sortie sans preuve du stop. Ne pas conclure à trois expirations ni soustraire ces lignes du PnL. `readPaperOrder` exige actuellement `fill.executedAt === cycle.triggeredAt` et `persistPaperOrderOutcome` recopie cette heure dans `lastTradeAt`. Cette égalité demeure obligatoire pour `IMMEDIATE`, jamais comme repli pour la nouvelle convention.

- Nouveau champ de campagne `passiveExecution: IMMEDIATE | NEXT_PRIMARY_CLOSE`, absence = `IMMEDIATE`, y compris après restauration. Enregistrer la convention dans la configuration validée, l’empreinte, le journal et les projections. Refuser une valeur inconnue ou incompatible (`INVALID_CONFIGURATION`).
- Premier périmètre : `paper`, politique de signaux active, `LIMIT_PASSIVE`, `FIVE_MINUTE`, mono et multi. Refuser l’option pour P7/target-exposure, live, perp ou une politique concurrente. Un ordre `MARKET` légitime reste sur son chemin actuel. Ne jamais convertir une limite non plaçable en marché. Nouvelle convention seulement à un démarrage explicitement configuré, livre à plat et sans engagement ; pas de migration implicite d’une campagne en cours.

### Cœur pur et acteur

```ts
declare function resolvePassiveAdmission(input: PassiveAdmissionInput): PassiveAdmission
declare function resolvePassiveReservation(input: PassiveExposureInput): PassiveReservation
declare function verifyPassiveSettlement(input: PassiveSettlementInput): PassiveSettlementVerdict
```

P0.4a : `models/paper-passive-runtime.types.ts`, `.ts` et `.machine.ts` avec tests colocalisés et exports dans `models/index.ts`. L’acteur XState v5 persistant orchestre les écritures et les commandes. Déléguer la décision OHLC à `paperPassiveOrderMachine`/`resolvePassiveOrder` existants ; ne pas créer une deuxième règle de contact. Une observation absente est traitée par la reprise bornée avant livraison à l’acteur de résolution. Son état final `failed` n’autorise pas une nouvelle intention.

1. L’admission exige ordre, décision, session, produit, risque, permissions, coûts, limite et heure valides. Figer l’identifiant client, cycle parent, côté, quantité, T, D, limite, exposition avant/après, convention, frais, protection applicable à T, portefeuille de référence et version. Même plafonnement spot, prix de risque et frais qu’au rejeu. À plat, `priorStop: null` ; position protégée sans preuve du stop → `MISSING_PRIOR_STOP`. Refus supplémentaires : `INVALID_RESERVATION`, `PENDING_ORDER_EXISTS`, `INVALID_ORDER`, `INVALID_TIME`, `INVALID_LIMIT_PRICE`. Jamais d’acceptation à partir d’une simple intention non confirmée par SQLite.
2. Calculer la réservation selon [INV-P1](multi-product-portfolio.md). La vérifier et l’inscrire dans la même transaction conditionnelle que le passage de `INTENT_PERSISTED` à `PENDING`, avec unicité d’une intention non résolue par session et produit. Relecture identique → même résultat. Identité réutilisée avec faits différents → `CONFLICTING_INTENT`, blocage et conservation des faits.
3. Vérifier la preuve du fill contre les faits figés : session, cycle, produit, ordre, sens, quantité, prix limite, frais maker, heure T+D, identifiant de fill et portefeuille absolu issus de l’unique calcul `executePaperOrder`. Ne jamais accepter `triggeredAt` ou `completedAt` comme preuve alternative. Une discordance donne `INVALID_FILL_PROOF`. Toute écriture utilise l’état attendu du journal, jamais seulement l’état mémoire.

### P0.4b — Transitions et transactions de l’agent

| État / événement | Transition, effet et garde |
| --- | --- |
| `submittingOrder` + `LIMIT_ACCEPTED` | Après commit de l’admission seulement, `persisting` avec `ORDER_PENDING`, puis planification. Le RPC n’est plus en vol ; l’engagement demeure dans le registre du produit. Le parent n’est pas terminal, `completed_at` reste nul. Une réponse perdue impose `reconcilingOrder` : une ligne `PENDING` réémet l’acceptation, jamais `ORDER_REJECTED` ni une seconde soumission. |
| `pending` + `ALARM_FIRED` | Après lecture marché et avant admission du nouveau créneau, chercher exclusivement le produit et la bougie `[T,T+D[`. `WAIT` replanifie sans décision ni avancement du watermark. À échéance, absence → reprises marché bornées du cycle, même cible persistée ; épuisement → `MISSING_EXECUTION_CANDLE`. Ambiguïté/incohérence → `INVALID_EXECUTION_CANDLE` sans substitution. |
| `pending` + `CANDLE_OBSERVED` | `EXPIRE` → `ORDER_EXPIRED` ; `CANCEL/PRIOR_STOP` → `CANCELLED` et intention de réduction durable unique ; `FILL` → `settling`. Les deux premières branches clôturent le parent, libèrent la réservation et journalisent le motif sans toucher au solde, frais ou délai de réentrée. Aucune sortie protectrice sur une position tout juste ouverte à partir d’une mèche antérieure. |
| `settling` + `FILL_CONFIRMED` | Transaction unique : transition conditionnelle, preuve, ligne `CONFIRMED`, parent `ORDER_CONFIRMED`, coûts, protection, portefeuille absolu versionné, libération et preuve P0.3. Une seule application du solde par révision ; une révision déjà dépassée ne doit jamais écraser le livre courant. Réhydrater la mémoire avant tout nouveau calcul. |
| `settling` + `OUTCOME_UNKNOWN` / `RESTORED` | `reconciling` : relire l’ordre et le livre. Si commit prouvé, restaurer sans resoumission ; si absence de commit prouvée et ligne encore `PENDING`, reprendre la même résolution sur les mêmes faits. Sinon reprises bornées puis `failed`, réservation maintenue. Les erreurs de stockage restent `PERSISTENCE_FAILURE`, jamais un refus du broker. |
| `pending` + `STOP_REQUESTED`, `KILL_SWITCH_ENGAGED` autorisés ou `PERMISSION_REVOKED` | Annulation conditionnelle sans fill. Pendant `settling` ou `reconciling`, bloquer les nouvelles décisions et rapprocher avant de conclure. Un commit antérieur gagne. Ignorer toute commande de contrôle non autorisée. |
| `failed` / `halted` + `RECOVERY_CONFIRMED` | Enregistrer la preuve seulement. Contrairement à la proposition initiale, ces états restent stables jusqu’à `RESET` technique explicite avec rapprochement prouvé. Aucune remise à zéro implicite. Voir [INV-B2](paper-book-durability.md). |

Après règlement, exécuter d’abord la réduction `PRIOR_STOP` par le chemin risque/permissions/market, avec clé dérivée du parent, quantité réductrice sans inversion et frais taker. Si refus, consigner le refus et ne pas réallouer sur la même clôture. Si créneau tardif et prix de sortie non admissible, bloquer les entrées jusqu’à résolution ; pas de cours historique fictivement exécutable. Réappliquer ensuite fraîcheur, déduplication et fenêtre de risque UTC au livre actualisé avant les indicateurs. Aucun ordre à l’arrêt d’un jeu de données sans bougie suivante : conserver `PENDING`.

### Invariants et vérification requise

1. **PR1 — PP1, PP2.** Valider les deux conventions et la restauration legacy. Reproduire les trois non-contacts avec stop connu ou explicitement absent, et refuser de conclure sur le stop manquant. Aucune mutation de capital à l’acceptation/expiration. Tester doublon, collision, réponse perdue après admission et commande concurrente.
2. **PR2 — PP3, PP5.** T+D−1, T+D, réveil tardif, minuit UTC, lacune récupérée puis épuisée, ambiguïté, gaps, protection BTC. Distinguer `triggeredAt`, T, T+D, confirmation et sauvegarde. Tester ouverture, renfort, réduction et inversion.
3. **PR3 — PP4.** Double contact long/short, identifiant protecteur relivré, arrêt, révocation, coupe-circuit et refus de réduction. Vérifier une seule réduction et aucun débit maker sur annulation.
4. **PR4 — stock et risque.** Deux produits en concurrence, plafond exact, réduction réservée, redémarrage, panne avant/après commit, preuve falsifiée, révision obsolète, purge et reset refusé. Vérifier les soldes absolus et l’absence de double frais.
5. **PR5 — consommateurs.** Étendre types et machine mère, interpréteur, journal, mémoire, télémétrie, historique PnL, API et dashboard, [preuves](paper-cycle-evidence.md) et [audit](paper-execution-audit.md). Mettre à jour le modèle Lean et ses vecteurs si la machine mère évolue ; vérifier `pnpm verify:formal`. Aucun nouvel événement en mode historique. P0.5 doit valider PP6 avant toute activation ; documenter notamment l’écart éventuel des prix MARKET (ouverture suivante du rejeu contre prix de décision de l’agent).
