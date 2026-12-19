# Modèle d’exécution du Trading Agent

## Amendement 2026-11-21 — Corrections de sûreté après audit

Le contrat normatif `trading-safety-corrections.md` complète les règles v7 : acteur unique partagé avec les commandes de contrôle, propriétaire d'exécution par créneau, événement `PAPER_PROTECTION_UPDATED` et protection paper persistée, sans modification des seuils v7.

Le Durable Object est un interpréteur de `tradingCycleMachine`. La phase XState
est persistée après chaque événement ; elle seule sélectionne l’effet suivant.

## Projection phase → effet

| Phase machine | Effet autorisé | Événements produits |
| --- | --- | --- |
| `scheduling` | garantir le schedule idempotent | `SCHEDULE_SUCCEEDED`, `SCHEDULE_FAILED` |
| `reconcilingAccount` | lire et valider le portefeuille Coinbase réel avant toute décision live | `ACCOUNT_RECONCILED`, `ACCOUNT_RECONCILIATION_FAILED` |
| `fetchingMarketData` | appeler le service marché interne | `MARKET_DATA_READY`, `MARKET_DATA_FAILED` |
| `computingIndicators` | moteur Prolog pur | `INDICATORS_COMPUTED`, `INDICATORS_FAILED` |
| `evaluatingStrategies` | registre pur | `STRATEGIES_EVALUATED`, `STRATEGIES_FAILED` |
| `allocating` | allocateur pur | `ALLOCATION_COMPLETED`, `ALLOCATION_FAILED` |
| `checkingRisk` | moteur de risque pur | `RISK_APPROVED`, `RISK_REJECTED`, `RISK_FAILED` |
| `persistingOrderIntent` | transaction SQLite de l’intention | `ORDER_INTENT_PERSISTED`, `ORDER_INTENT_FAILED` |
| `authorizing` | autorisation éphémère de l’adapter | `AUTHORIZATION_READY`, `AUTHORIZATION_FAILED` |
| `submittingOrder` | exécution paper ou workflow Coinbase protégé | `ORDER_CONFIRMED`, `ORDER_REJECTED`, `ORDER_NO_LONGER_NEEDED`, `ORDER_OUTCOME_UNKNOWN`, `ORDER_PROTECTION_FAILED` |
| `reconcilingOrder` | résolution idempotente par `clientOrderId`, vérification de la protection et des faits de compte | `ORDER_RECONCILED`, `ORDER_NO_LONGER_NEEDED`, `ORDER_PROTECTION_FAILED`, `RECONCILIATION_FAILED` |
| `cancelling` | stop contrôlé ou kill Coinbase complet suivant `shutdownMode` | `EFFECT_CANCELLED`, `EFFECT_CANCEL_FAILED` |
| `persisting` | transaction SQLite de l’issue | `PERSIST_SUCCEEDED`, `PERSIST_FAILED` |

Les phases `retrying*` ne déclenchent aucun effet immédiatement. Un réveil
ultérieur émet `RETRY_TIMER_ELAPSED`; les compteurs et limites restent dans le
contexte de la machine.

Amendement du 13 octobre 2026 : `MARKET_DATA_READY.evaluatedAt` est lu via
l'horloge injectée après le fetch et son checkpoint, juste avant l'événement.
La garde juge la fraîcheur à cet instant, jamais à l'heure du déclenchement
original d'un cycle repris. Contrat : `market-data-freshness.md`.

Amendement du 13 octobre 2026 : un réveil de grille pendant un cycle reprend
d'abord celui-ci sans `ALARM_FIRED`. Le shell publie son issue et ses alertes,
puis consulte `cycle-wake.md` pour lancer une seule nouvelle invocation si
l'état courant est `waiting`. Son identité est nouvelle ; une alarme ponctuelle
de retry ou une commande de contrôle ne lance jamais cette suite.

## État durable

- L’état synchronisé contient uniquement la configuration validée, la phase et
  le contexte XState, un résumé du dernier cycle, le portefeuille paper, le
  dernier `lastPaperMark` accepté et le dernier snapshot d’indicateurs.
- SQLite contient les cycles, intentions, statuts d’ordre, fills et erreurs.
- L’état XState est persisté avant tout effet pouvant soumettre un ordre.
- Une intention `SUBMITTING` retrouvée au réveil ne peut pas être soumise une
  seconde fois : l’adapter doit réconcilier le `clientOrderId`.
- Un kill demandé pendant une soumission ou une réconciliation résout d'abord
  l'intention en vol, en persiste l'issue, puis exécute le contrôle de compte.
  L'état `halted` exige `killCompleted=true`; le seul drapeau de demande ne
  suffit jamais.
- À la restauration, tout champ de contexte ajouté à une release est normalisé
  vers sa valeur fail-closed explicite avant `resolveState`. Un snapshot legacy
  ne peut laisser ni garde ni identifiant de contrôle dépendre de `undefined`.
- Une restauration de session portefeuille invalide désarme l'agent et
  conserve le book. Elle ne le remplace pas par le capital initial. Contrat :
  `models/paper-book-durability.md` (INV-B1 à INV-B5).
- `EFFECT_CANCEL_FAILED` marque une défaillance terminale puis passe par
  `persisting`. Après `PERSIST_SUCCEEDED`, cette défaillance est prioritaire sur
  stop, kill et scheduling et atteint uniquement `failed`.
- La réponse `/state` (et les réponses de commande qui transportent l'état)
  expose en supplément `portfolioSummary`, projection pure de la hiérarchie
  portefeuille calculée à la lecture et jamais persistée — contrat et
  invariants dans `models/state-portfolio-contract.md` (dao #34). La forme
  mono-produit de la réponse est figée : champs additionnels uniquement.

## Amendement DAO #62 — mark paper et mesure exposée

`lastPaperMark` est une donnée de mesure distincte du portefeuille comptable et
du contexte de la machine. Sa forme est celle de
`PaperValuationMark` (`price`, `source` fermée `*_CANDLE_CLOSE`, `timeframe`,
`candleClosedAt`, `maxMarketStalenessMs`). Le runtime la remplace uniquement après un snapshot marché
accepté, en dérivant `candleClosedAt` depuis le début de bougie et la table
canonique `TIMEFRAME_MILLISECONDS`. Un échec marché conserve le dernier mark
sans en rafraîchir la date. Le mark et sa date sont restaurés ensemble; un état
legacy ou incohérent se normalise vers `null` et produit `unavailable`.
Avant toute persistance, le mark candidat est validé puis copié et gelé par le
modèle `normalizePaperValuationMark`. Un candidat absent ou invalide conserve
uniquement le précédent mark s’il est lui aussi valide; une ancienne valeur
invalide se normalise à `null`. La même règle s’applique aux sessions
multi-produits et à leur restauration; elle ne choisit aucun effet ou
événement XState.

Pour un cycle paper, `accountEquity` de la télémétrie et de l’API est la
projection de `portfolio.cash + portfolio.positionQuantity * mark.price`,
après fill, via `projectPaperValuation`. L’heure de mesure est l’heure de fin
du cycle; la qualité est recalculée sur cette heure et
la politique de péremption capturée avec le mark. Le risque continue à recevoir ses
entrées actuelles dans `RunTradingCycleResult`; le nouveau champ de télémétrie
ne retourne pas vers l’interpréteur ni vers `checkRisk`.

Dans une session multi-produits, `PortfolioProductRuntime` porte un
`lastPaperMark` par produit. Le `portfolioSummary` API projette les valeurs et
expositions depuis ces faits, à un `asOf` fourni, et qualifie l’agrégat. Les
valeurs de l’orchestrateur utilisées par l’admission restent inchangées dans
#62. À la restauration d’un snapshot pré-amendement, les marques manquantes
restent indisponibles; elles ne sont pas reconstruites depuis `averagePrice`.

## Contrôle et permissions

Le Worker authentifie les routes de contrôle avec un secret. Le Durable Object
reçoit ensuite une commande typée et la traduit en événement XState. Les mises à
jour d’état provenant d’une connexion cliente sont rejetées synchroniquement.

Une instance est nommée par une clé stable dérivée de `(produit × stratégies)`.
La configuration n’est modifiable que lorsque la machine est `stopped`.

## Adapter Coinbase live

Le mode `live` n’est activable que si le Worker confirme explicitement
`LIVE_TRADING_ENABLED=true` et dispose, côté serveur, d’une clé CDP ES256 avec
les permissions nécessaires. La configuration, l’état synchronisé et SQLite ne
contiennent jamais la clé privée ni un JWT.

Chaque appel Coinbase reçoit un JWT neuf, signé pour la méthode, l’hôte et le
chemin exacts. Sa durée de vie est au plus de 120 secondes et son nonce est
unique. L'intention persistée utilise `client_order_id` comme clé
d'idempotence. Un BUY est envoyé avec un bracket `trigger_bracket_gtc` attaché
et n'est confirmé qu'après réconciliation de l'ordre parent, de son
`attached_order_id`, de la quantité protégée et des prix arrondis aux incréments
du produit. Un parent terminal avec quantité exécutée nulle est un rejet propre :
aucun `attached_order_id` n'est alors requis.

Avant un SELL directionnel, le workflow `liveSellProtectionMachine` annule et
confirme l'absence des protections connues, relit le compte, vend uniquement la
quantité de l'intention persistée puis relit le résiduel. Un résiduel non nul
reçoit exactement un nouveau bracket confirmé. Une course, une issue inconnue
ou un défaut de protection délègue au kill switch : le résultat normal est
interdit tant que le compte n'est pas plat ou correctement reprotégé.
L'état XState du SELL, le dernier snapshot de compte, la soumission et le plan
protecteur sont checkpointés dans SQLite avant chaque effet. Un réveil reprend
ce checkpoint avec les mêmes identifiants idempotents ; il ne repasse jamais par
la réconciliation générique qui pourrait ignorer la protection résiduelle. Un
échec d'écriture du prochain checkpoint reste une issue inconnue retryable : le
dernier point durable est repris, jamais converti en succès ou échec terminal
qui abandonnerait une position potentiellement non protégée.

Une réponse Coinbase explicite `success=false` ou un HTTP 4xx non ambigu produit
un rejet. Une coupure réseau, un timeout ou un HTTP 5xx après le début d’un POST
produit toujours une issue inconnue. La réconciliation retrouve l'ordre par le
même `client_order_id`, peut rejouer strictement la même requête idempotente si
le protocole l'exige, puis lit son statut avec son `order_id`. Seul un ordre
terminal (`FILLED`, ou terminal sans quantité exécutée) ferme la réconciliation ;
les statuts intermédiaires restent retryables. Pour le kill, un nouvel
identifiant de liquidation n'est permis après recovery qu'après annulation
confirmée des ordres précédents et un nouveau snapshot de compte prouvant le
résiduel.

## Amendement 2026-09-28 — retries planifiés, équité paper, grille et décision manquée

Source : `docs/analysis/analyse-paper-session-2026-09-28.md` ;
modèles `market-retry-schedule.md`, `daily-risk.md`, `cycle-schedule.md`.

1. **Retries marché.** La règle « les phases `retrying*` ne déclenchent aucun
   effet immédiatement » est désormais outillée : en `retryingMarketData`,
   l'interpréteur consulte `artifacts.marketRetry` et `planMarketRetry`,
   persiste l'échéance (checkpoint) avant de programmer une alarme ponctuelle
   `retryTick`, et n'émet `RETRY_TIMER_ELAPSED` qu'à `now ≥ nextRetryAt`. Les
   autres phases `retrying*` gardent leur comportement actuel (réémission au
   même passage) : hors périmètre de cet amendement.
2. **Équité paper du risque journalier.** `resolveCycleDailyRiskStart/Completion`
   paper reçoivent la valorisation `projectPaperValuation` sur le dernier mark
   accepté et délèguent à `resolvePaperDailyRisk` ; l'interpréteur ne ré-ancre
   plus la fenêtre paper sur l'équité de réconciliation au coût.
3. **Planification.** `ensureSchedule` résout `resolveCycleSchedule` : cron
   aligné quand l'intervalle le permet, sinon intervalle ; l'état de
   planification persisté porte `kind` et `expression`.
4. **Décision manquée.** Après chaque cycle terminé, le runtime évalue la règle
   de `cycle-schedule.md §3` et émet `decision.missed` au plus une fois par
   bougie ; `lastMissedDecisionCandleClosedAt` est persisté (mono-produit et par
   produit) et normalisé à `null` à la restauration.

## Amendement 2026-10-10 — politique d'exposition cible P7 (paper)

Source normative : `models/target-exposure.md` (revu). Sous la variante de
sizing `TARGET_EXPOSURE`, la phase `allocating` produit l'ordre à partir de
`planTargetExposure` (au plus une intention MARKET, identifiant de
l'allocateur) au lieu d'`allocateSignals` ; la phase `checkingRisk` applique
`targetExposureRiskGate` (une réduction n'est bloquée ni par la perte
journalière ni par l'admission portefeuille, INV-T7). Aucune phase, aucun
événement ni aucune transition de `trading-cycle.machine.ts` ne change ; la
garde « une décision par bougie » est inchangée.


## Amendement 2026-11-18 — Clôture bornée par position, sortie protectrice Paper (SL/TP) et exécution passive Paper

### 1. Constat

Sur la campagne Paper `ONE_MINUTE` multi-produits (`btc-usd--multi`), trois frictions empêchent la rotation du capital et la réalisation du PnL :
1. `allocateSignals` plafonne les ordres `SELL` par `capitalAvailable` (cash) et non par la quantité réellement détenue (`positionQuantity`), provoquant des rejets `RISK_REJECTED` (`SELL_EXCEEDS_POSITION`) dès qu'un signal de vente dépasse la position ouverte, ou laissant un résidu non nul qui maintient `positionSide === "LONG"`.
2. En mode `paper`, les bornes `stopLossPrice` et `takeProfitPrice` sont calculées mais ne déclenchent aucune clôture automatique lorsque le prix de clôture de la bougie les franchit.
3. En mode `paper` avec `executionStyle === "LIMIT_PASSIVE"`, l'absence de `fetchOrderBook` fait retomber tous les ordres en `MARKET` (frais taker `6 bps` + slippage `2 bps` au lieu de `makerFeeBps: 1` et `0` slippage).

### 2. Résolution pure

1. **Clôture et plafonnement `SELL` sur la position détenue (`@dodash/allocator`)** :
   - `AllocationInput` accepte `positionQuantities?: Readonly<Record<string, number>>` et `closeFullPositionOnSell?: boolean`.
   - Pour un signal net vendeur (`net < 0`), lorsque `positionQuantities[productId]` est fourni :
     - Si `positionQuantities[productId] <= minNetQuantity`, aucun ordre `SELL` n'est alloué.
     - Si `closeFullPositionOnSell === true`, la quantité `SELL` allouée est exactement `positionQuantities[productId]` (clôture intégrale sans poussière résiduelle).
     - Sinon, la quantité `SELL` est bornée par `Math.min(Math.abs(net), positionQuantities[productId])` (sans plafonnement par le cash disponible).
2. **Sortie protectrice automatique en mode Paper (`interpreter.ts`)** :
   - En `executionMode === "paper"`, lorsque `portfolio.positionQuantity > 0` et `portfolio.averagePrice > 0`, les seuils Stop-Loss et Take-Profit effectifs sont résolus à partir de `risk` (`atrStopLossMultiple` / `atrTakeProfitMultiple` avec `indicators.atr`, ou `stopLossBps` / `takeProfitBps`).
   - Si `lastCandle.close <= stopLossPrice` ou `lastCandle.close >= takeProfitPrice`, un signal de sortie prioritaire `SELL` de taille `portfolio.positionQuantity` (`confidence: 1`) est transmis à l'allocateur pour fermer intégralement la position.
3. **Top-of-book synthétique Paper pour `LIMIT_PASSIVE`** :
   - En `executionMode === "paper"` avec `executionStyle === "LIMIT_PASSIVE"`, si aucun carnet externe n'est fourni, le prix `lastCandle.close` forme un `OrderBookTop` synthétique (`bestBid: close, bestAsk: close, spreadBps: 0`), permettant l'émission d'un ordre `LIMIT` passif facturé à `makerFeeBps`.

### 3. Invariants

- **INV-AR1** : Aucun ordre `SELL` alloué avec `positionQuantities` fourni ne peut dépasser `positionQuantities[productId]`.
- **INV-AR2** : Le comportement V1 de `allocateSignals` lorsque `positionQuantities` est omis reste bit-à-bit identique.
- **INV-AR3** : Le mode `live` et le mode `perp` ne sont pas affectés par le carnet synthétique Paper ni par la sortie protectrice Paper.

### 4. Vérification requise

- `allocateSignals` avec `positionQuantities` plafonne un `SELL` trop grand à la position détenue et ferme `100 %` de la position lorsque `closeFullPositionOnSell === true`.
- En cycle `paper`, le franchissement du Take-Profit ou du Stop-Loss sur une position ouverte génère un `ORDER_CONFIRMED` `SELL` liquidant toute la position.
- En cycle `paper` avec `executionStyle: "LIMIT_PASSIVE"` et `makerFeeBps: 1`, l'ordre est exécuté en `LIMIT` avec `1 bps` de frais et `0` slippage.
- En mode `paper` `positionAware`, la distance SL/TP avec ATR respecte un plancher minimal en `bps` (`stopLossBps` / `takeProfitBps`), et un signal `SELL` non protecteur (`BREAKOUT_DOWN`) est ignoré tant que le RSI reste en zone de survente (`rsi < oversold`), éliminant le ping-pong `BUY ↔ SELL` à 1 minute.
- Lorsque `closeFullPositionOnSell === true` et `positionQuantities[productId] > minNetQuantity`, tout signal `BUY` additionnel est ignoré par `allocateSignals` (pas de pyramidage sur position longue déjà ouverte).
- En mode `paper` `positionAware` à l'intérieur du corridor `[stopLossPrice, takeProfitPrice]`, un signal `SELL` non protecteur de stratégie (`EMA_CROSS_DOWN`, `BREAKOUT_DOWN`) n'est exécuté que si le rebond a atteint la zone neutre/haute (`rsi >= 55`) ou si la position est déjà en gain net au-dessus du coût moyen (`close > averagePrice * 1.0005`), évitant la liquidation à 100 % en perte sur micro-croisement EMA.

## Amendement 2026-11-18 (v2) — Exemption de risque sur les ventes de clôture, indexation/purge SQLite, fraîcheur ticker 30s, filtre de régime directionnel (+DI/-DI) et Breakeven / Trailing Stop Paper

### 1. Correctifs de sûreté et de performance

1. **Exemption des ventes réduisant une position longue (`@dodash/risk`)** :
   - Un ordre `SELL` qui réduit ou clôture une position longue existante (`intent.side === "SELL" && currentPositionQuantity > 0 && intent.quantity <= currentPositionQuantity + 1e-12`) réduit le risque d'exposition.
   - Il ne doit jamais être rejeté par `DAILY_LOSS_LIMIT`, `COOLDOWN_ACTIVE`, `ORDER_NOTIONAL_LIMIT`, `POSITION_NOTIONAL_LIMIT` ni `GROSS_EXPOSURE_LIMIT` (seuls `KILL_SWITCH_ACTIVE` et `SPOT_SHORT_FORBIDDEN` s'appliquent).
   - Dans `resolveProtectionDistances`, lorsque l'ATR est actif, les distances `stopDistance` et `takeDistance` respectent `Math.max(rawAtrDistance, bpsDistance)` afin que `stopLossBps` et `takeProfitBps` constituent un plancher minimal cohérent avec l'interpréteur.
2. **Indexation et purge bornée de `dodash_cycles` (`trading-agent.ts`)** :
   - Création idempotente des index `idx_dodash_cycles_triggered_at`, `idx_dodash_cycles_outcome_triggered_at` et `idx_dodash_orders_cycle_id`.
   - Lors de la persistance d'un cycle `NO_ACTION`, purge des lignes `NO_ACTION` au-delà des 400 plus récentes (tous les cycles `ORDER_CONFIRMED`, `RISK_REJECTED` et `FAILED` sont intégralement conservés).
3. **Fraîcheur maximale de 30 secondes sur le cache ticker Coinbase (`coinbase.ts`)** :
   - Lors de la lecture du cache `market:ticker:v1:${productId}`, une entrée dont l'âge `nowSec - cached.observedAt` dépasse `Math.min(cacheTtlSeconds, 30)` est ignorée et rafraîchie en direct, évitant tout rejet `EXECUTION_PRICE_DIVERGENCE` dû à un cache KV de 300s.

### 2. Axe 1 — Filtre de Régime Directionnel (`+DI / -DI / ADX`) & Sizing Adaptatif

En mode `paper` `positionAware`, lorsque `portfolio.positionQuantity === 0` et que les indicateurs directionnels (`plusDi`, `minusDi`, `trendStrength`, `emaFast`, `emaSlow`, `rsi`) sont présents :
- **Régime `BEARISH`** (`minusDi > plusDi * 1.25 && trendStrength >= 22 && emaFast < emaSlow`) :
  - Les signaux `BUY` de suivi de tendance (`ema-cross`, `breakout`) sont filtrés.
  - Les signaux `BUY` de `rsi-reversion` exigent une survente profonde (`rsi <= 22`) et leur `suggestedSize` est réduite de moitié (`× 0.5`).
- **Régime `BULLISH`** (`plusDi > minusDi * 1.25 && trendStrength >= 20 && emaFast >= emaSlow`) :
  - Les signaux `BUY` reçoivent un multiplicateur de taille `× 1.15` (toujours borné par `maxDecisionNotional` et `checkRisk`).
- **Régime `RANGE`** : taille nominale (`× 1.0`).

### 3. Axe 2 — Breakeven Stop & Trailing Stop Dynamique sans état additionnel

En mode `paper` `positionAware`, lorsqu'une position longue est ouverte (`portfolio.positionQuantity > 0 && portfolio.averagePrice > 0`) :
- Le plus haut prix atteint depuis l'entrée (`highWaterMark`) est reconstruit purement à partir des bougies du snapshot postérieures ou égales à `input.lastTradeAt` (`c.start >= input.lastTradeAt`) :
  `highWaterMark = Math.max(portfolio.averagePrice, last.close, ...candlesSinceEntry.map(c => c.high))`
- Soit `peakGainBps = ((highWaterMark - portfolio.averagePrice) / portfolio.averagePrice) * 10_000` :
  - **Palier Breakeven (`peakGainBps >= 22`)** : le Stop-Loss remonte au minimum à `portfolio.averagePrice * 1.0005` (`+5 bps`, couvrant les frais aller-retour).
  - **Palier Trailing Stop (`peakGainBps >= 35`)** : le Stop-Loss suit le plus haut à `Math.max(portfolio.averagePrice * 1.0010, highWaterMark - Math.max(atrVal ?? 0, highWaterMark * 0.0018))`.
- Si `last.close <= effectiveStopLossPrice`, l'interpréteur émet un signal `SELL` prioritaire fermant 100 % de la position (`PAPER_TRAILING_STOP` si `effectiveStopLossPrice > portfolio.averagePrice`, sinon `PAPER_STOP_LOSS`).

## Amendement 2026-11-19 (v3) — Calibration 1m : Régime Baissier, Anti-Revenge-Buying & Asymétrie Gain/Perte

En mode `paper` avec `positionAware === true` :

1. **Calibration 1-minute du filtre `BEARISH` et sizing défensif sous EMA** :
   - Le régime `BEARISH` est actif dès que `minusDi > plusDi * 1.2 && trendStrength >= 15 && emaFast < emaSlow` (seuil ADX abaissé de `22` à `15` pour capturer les glissades régulières en 1-minute). En `BEARISH`, seuls les `BUY` de `rsi-reversion` avec `rsi <= 22` sont conservés, avec `suggestedSize * 0.4`.
   - Hors `BEARISH` et `BULLISH`, si `emaFast < emaSlow` (rebond contre-tendance), tout signal `BUY` voit sa taille réduite à `suggestedSize * 0.4` afin d'éviter l'explosion de notionnel sur les chutes de RSI.
2. **Plancher de cooldown post-clôture (anti-revenge-buying)** :
   - Lorsque `portfolio.positionQuantity === 0` et `input.lastTradeAt !== null`, si `now - input.lastTradeAt < Math.max(risk.cooldownMs, 300_000)` (5 minutes minimum après une clôture), les signaux `BUY` sont filtrés pour empêcher tout rachat à la bougie suivante après un Stop-Loss.
3. **Seuil de sortie anticipée en gain relevé à `+25 bps` / `RSI >= 65`** :
   - À l'intérieur du corridor `[stopLossPrice, takeProfitPrice]`, un signal `SELL` non protecteur est ignoré tant que `rsi < 65` et `last.close <= portfolio.averagePrice * 1.0025` (`+25 bps`), afin que les gagnants atteignent le Breakeven (`+22 bps`), le Trailing Stop (`+35 bps`) ou le Take-Profit (`+55 bps`).

## Amendement 2026-11-19 (v4) — Filtre de Tendance Horaire (`EMA 60`) & Long/Short Symétrique en Paper

Strictement borné à `executionMode === "paper"` avec `positionAware === true` (le mode `live` spot reste `allowShort: false` / `SPOT_SHORT_FORBIDDEN`) :

1. **Support `allowShort?: boolean` (défaut `false`) de bout en bout** :
   - **Stratégies** (`rsi-reversion`, `ema-cross`, `breakout`) : lorsque `allowShort === true`, `FLAT` autorise `BUY` et `SELL` ; `LONG` bloque `BUY` ; `SHORT` bloque `SELL`.
   - **Allocateur** (`allocateSignals`) : en `LONG`, `net < 0` ferme `heldQty` ; en `SHORT` (`heldQty < -minNet`), `net > 0` couvre `Math.abs(heldQty)` sans inversion en un seul ordre ; en `FLAT`, `net > 0` ouvre un `LONG` et `net < 0` ouvre un `SHORT` plafonnés par `remainingNotional / price`.
   - **Risque** (`checkRisk`) : `SPOT_SHORT_FORBIDDEN` est levé uniquement si `config.allowShort === true`. Tout ordre réduisant une position (`SELL` sur `LONG` ou `BUY` sur `SHORT`, `quantity <= |currentPositionQuantity|`) est exempté des limites perte/cooldown/exposition.
   - **Paper Broker** (`executePaperOrder`) : lorsque `config.allowShort === true`, un `SELL` ouvrant un `SHORT` vérifie la marge cash (`notional + fee <= portfolio.cash + cashTolerance`) et applique la comptabilité short (`positionQuantity < 0`, `realizedPnl` au rachat `BUY` = `(averagePrice - price) * closedQuantity - fee`).
2. **Filtre de tendance horaire (`EMA 60` sur les 200 bougies `1m`)** :
   - Calculé purement sur `candles.map(c => c.close)` dès que `candles.length >= 60`.
   - **Tendance horaire haussière (`last.close >= ema60`)** : `BUY` autorisé (`1,15×` en `BULLISH`, `1,0×` neutre, `0,4×` si `emaFast < emaSlow`) ; ouverture `SELL` (short) bloquée sauf `rsi-reversion` avec `rsi >= 80` (`0,4×`).
   - **Tendance horaire baissière (`last.close < ema60`)** : ouverture `SELL` (short) autorisée (`1,15×` en `BEARISH`, `1,0×` neutre, `0,4×` si `emaFast > emaSlow`) ; ouverture `BUY` (long) bloquée sauf `rsi-reversion` avec `rsi <= 20` (`0,4×`).
3. **Protection & Breakeven / Trailing Stop symétrique sur `SHORT` (`positionQuantity < 0`)** :
   - `baseStopLossPrice = averagePrice + stopDistance`, `takeProfitPrice = averagePrice - takeDistance`.
   - `lowWaterMark = Math.min(averagePrice, last.close, ...candlesSinceEntry.map(c => c.low))`, `peakGainBps = ((averagePrice - lowWaterMark) / averagePrice) * 10_000`.
   - Breakeven (`peakGainBps >= 22`) → `stopLossPrice <= averagePrice * 0.9995` ; Trailing (`peakGainBps >= 35`) → `stopLossPrice <= Math.min(averagePrice * 0.999, lowWaterMark + Math.max(atr, lowWaterMark * 0.0018))`.
   - Hors SL/TP, un `BUY` stratégie non protecteur est ignoré tant que `rsi > 35` et `last.close >= averagePrice * 0.9975` (`< +25 bps`).
4. **Projection `/pnl` & Dashboard** :
   - `models/dashboard-pnl-history.ts` et `apps/dashboard/src/dashboard-api.ts` acceptent `positionQuantity` signé (`< 0` pour `SHORT`) avec `grossExposure = |positionQuantity| * markPrice`.

## Amendement 2026-11-20 (v5) — Calibration Wide Trailing (`V5B`) validée par backtest `5m`

Suite à l'étude d'ablation sur 5 jours réels Hyperliquid (`5m`, 1 441 bougies/paire), le Breakeven (`+22 bps`) et le Trailing Stop (`+35 bps` / recul `18 bps`) s'avéraient trop serrés (coupure prématurée de `117` trades gagnants). Ils sont remplacés par le **Wide Trailing symétrique (`V5B`)** :

- **LONG (`positionQuantity > 0`)** : le plancher dynamique ne s'active qu'à partir de `peakGainBps >= 75` à `Math.max(portfolio.averagePrice * 1.001, highWaterMark - Math.max(useAtr ? atrVal * 1.5 : 0, highWaterMark * 0.004))`. En deçà de `+75 bps`, `baseStopLossPrice` reste inchangé pour laisser le trade atteindre le Take-Profit.
- **SHORT (`positionQuantity < 0`)** : le plafond dynamique ne s'active qu'à partir de `peakGainBps >= 75` à `Math.min(portfolio.averagePrice * 0.999, lowWaterMark + Math.max(useAtr ? atrVal * 1.5 : 0, lowWaterMark * 0.004))`.

## Amendement 2026-11-21 (v6) — Garde anti-micro-sortie en frais (`RSI 75/25` + plancher net `+5 bps`)

À l'intérieur du corridor `[stopLossPrice, takeProfitPrice]`, une sortie anticipée sur signal stratégie non protecteur n'est autorisée que si elle dégage un gain net suffisant :
- **LONG** : autorisée uniquement si `last.close > averagePrice * 1.0025` (`+25 bps`) **ou** (`rsi >= 75 && last.close > averagePrice * 1.0005`), éliminant les sorties à l'équilibre qui paient uniquement les frais.
- **SHORT** : autorisée uniquement si `last.close < averagePrice * 0.9975` (`+25 bps`) **ou** (`rsi <= 25 && last.close < averagePrice * 0.9995`).

## Amendement 2026-11-21 (v7) — Stop-Loss Paper `MARKET`, filtre de tendance multi-horizon (`EMA 180`/`EMA 60`), suppression du contre-tendance `0,4×`, seuils `5m` et symétrie comptable `SHORT`

### 1. Constat (campagne V5B `2026-11-20 10:15 → 2026-11-21 09:30 UTC`, `N = 231` AR vérifiés)

1. **Coût irréaliste des Stop-Loss paper** : en mode `LIMIT_PASSIVE`, les 80 sorties `PAPER_STOP_LOSS` étaient exécutées au `close` en `LIMIT` (`1 bps` maker, `0` slippage) via le carnet synthétique, alors qu'un stop d'urgence réel s'exécute en `MARKET` (`feeBps + slippageBps`).
2. **Entrées contre-tendance perdantes** : sur une baisse de `-6,23 %`, `EMA 60` sur bougies `1m` (demi-vie ~20 min) a laissé passer 91 `LONG` (`-$30,54`, `PF 0,66`) contre 140 `SHORT` (`+$54,77`, `PF 1,45`) ; les entrées contre-tendance `0,4×` (`< 300 $`) affichent `WR 42,4 %` et `-9,0 bps/AR`.
3. **Calibration `5m` & alignement Wide Trailing (`+75 bps`)** : avec `takeProfitBps = 55` en `1m`, le Take-Profit fermait avant l'activation du Wide Trailing (`+75 bps`). Sur `FIVE_MINUTE` (où `takeProfitBps` vise `120–150 bps`), le seuil de sortie anticipée sur signal stratégie (`+25 bps` / `+5 bps` RSI) reste trop bas face à l'ATR `5m`.
4. **Asymétrie comptable `SHORT`** : dans `executePaperOrder` (`packages/paper-execution/src/index.ts`), `averagePrice` incluait les frais d'entrée sur `LONG` (`+fee`) mais pas sur `SHORT` (`0`), surestimant `realizedPnl` sur chaque clôture `SHORT` du montant des frais d'entrée par rapport au delta de cash réel.

### 2. Résolution pure

1. **Exécution `MARKET` sur `PAPER_STOP_LOSS` (`interpreter.ts`)** :
   - Lorsqu'un signal protecteur de sortie émis en `paper` porte `reasonCode === "PAPER_STOP_LOSS"`, l'appel à `allocateSignals` force `executionStyle: "MARKET"` et omet `orderBooks` (aucun carnet synthétique), afin que `executePaperOrder` applique `feeBps` (taker) et `slippageBps`.
   - `PAPER_TAKE_PROFIT`, `PAPER_TRAILING_STOP`, les ouvertures et les sorties stratégie conservent `input.configuration.executionStyle`.
2. **Filtre de tendance multi-horizon et blocage strict du contre-tendance (`interpreter.ts`)** :
   - Période `trendEmaPeriod = input.configuration.timeframe === "ONE_MINUTE" ? 180 : 60` (3 h en `1m`, 5 h en `5m`), calculée sur `candles.map(c => c.close)` dès que `candles.length >= trendEmaPeriod`.
   - Tendance baissière (`last.close < trendEma`) : toute ouverture `BUY` est bloquée (`null`), y compris `rsi-reversion`.
   - Tendance haussière (`last.close >= trendEma`) : toute ouverture `SELL` est bloquée (`null`), y compris `rsi-reversion`.
   - Contre-régime directionnel (`isBearishRegime` pour `BUY`, `isBullishRegime` pour `SELL`) : bloqué (`null`), supprimant les entrées `0,4×` en rattrapage de couteau.
3. **Seuils de sortie anticipée adaptés au timeframe (`interpreter.ts`)** :
   - En `ONE_MINUTE` : inchangés (`+25 bps` ou `RSI >= 75 / <= 25` avec gain net `> +5 bps`).
   - En `timeframe !== "ONE_MINUTE"` (ex. `FIVE_MINUTE`) : sortie stratégie non protectrice autorisée uniquement si le gain dépasse `+45 bps` (`1.0045` / `0.9955`) **ou** (`RSI >= 75 / <= 25` et gain net `> +15 bps`, soit `1.0015` / `0.9985`).
4. **Symétrie comptable `SHORT` (`packages/paper-execution/src/index.ts`)** :
   - Lors de l'ouverture ou de l'augmentation d'un `SHORT` (`sameDirection && intent.side === "SELL"`), `averagePrice = (|current| * portfolio.averagePrice + |delta| * price - fee) / |nextQuantity|` (base nette encaissée après frais d'entrée), à condition que le numérateur soit strictement positif (garanti par `feeBps < 10_000`).

### 3. Invariants additionnels

- **INV-AR4** : En mode `paper`, un `PAPER_STOP_LOSS` produit toujours un `OrderIntent` de type `MARKET` (`limitPrice === null`), même lorsque `executionStyle === "LIMIT_PASSIVE"`.
- **INV-AR5** : Aucune ouverture `BUY` n'est émise lorsque `last.close < trendEma` (avec `trendEmaPeriod = 180` en `1m`, `60` sinon), et aucune ouverture `SELL` lorsque `last.close >= trendEma`.
- **INV-AR6** : Sur un cycle complet ouverture + clôture intégrale en `executePaperOrder` (LONG ou SHORT, sans flux externe), `realizedPnl === cashFinal - cashInitial` à la précision flottante près.
- **INV-AR7** : Les modes `live` et `perp` ne sont pas affectés par ces règles `paper`.

### 4. Vérification requise

- `executePaperOrder` sur `SHORT` : `averagePrice` intègre les frais d'entrée (`price - fee / qty`) et `realizedPnl` à la clôture égale exactement `cashFinal - cashInitial`.
- `runTradingCycle` en `paper` + `LIMIT_PASSIVE` + `positionAware` : un `PAPER_STOP_LOSS` émet un ordre `MARKET` (`limitPrice: null`, frais `feeBps` + `slippageBps`), tandis qu'un `PAPER_TAKE_PROFIT` reste en `LIMIT` (`makerFeeBps`, `0` slippage).
- `runTradingCycle` en `paper` + `positionAware` : aucune ouverture `BUY` contre-tendance sous `trendEma` même avec `RSI <= 20` ; en `FIVE_MINUTE`, une sortie stratégie à `+30 bps` (sous `+45 bps` et `RSI < 75`) est filtrée.

## Amendement 2026-11-24 (v8) — Correctifs Clôture Short/Spread/Breakout, TP Ancré & Mèche, Anti-Climax Chase et Risk-Based Sizing

### 1. Correctifs de sûreté d'exécution
1. **Couverture garantie des `SHORT` (`packages/paper-execution/src/index.ts`)** : lorsque `config.allowShort === true`, un `BUY` ne vérifie `INSUFFICIENT_CASH` que sur la quantité ouvrant un `LONG` net (`openingLongQty = Math.max(0, intent.quantity - Math.max(0, -portfolio.positionQuantity))`), afin qu'un rachat de couverture (`SHORT -> FLAT`) ne soit jamais rejeté. Le cash résultant reste borné `>= 0`.
2. **Priorité de clôture face au spread & Trailing Stop `MARKET` (`allocator.ts` & `interpreter.ts`)** : dans `allocateSignals`, `isClosingOrder` contourne `isSpreadBlocked(book, maxSpreadBps)`. Dans `interpreter.ts`, `PAPER_TRAILING_STOP` force `MARKET` comme `PAPER_STOP_LOSS`.
3. **TP ancré à l'entrée & exécution sur mèche (`paper-position-protection.ts` & `interpreter.ts`)** : `takeProfitPrice` conserve `carried?.takeProfitPrice` tant que la position est inchangée. Si une bougie strictement postérieure à `lastTradeAt` touche `takeProfitPrice` en séance (`last.high >= takeProfitPrice` en `LONG`, `last.low <= takeProfitPrice` en `SHORT`) sans clôturer au-delà, `PAPER_TAKE_PROFIT` est exécuté en `LIMIT` au prix `takeProfitPrice`.
4. **Filtre volume `breakout` limité aux entrées (`packages/strategies/src/breakout.ts`)** : lorsque `positionAware === true`, `minRelativeVolume` ne bloque que lorsque `positionSide === undefined || positionSide === "FLAT"`.

### 2. Leviers de rentabilité (Sizing & Sélection d'entrée)
1. **Agrégation sans empilement (`combineMode: "MAX"` dans `allocator.ts`)** : lorsque `combineMode === "MAX"`, l'allocateur retient le `max` des signaux concordants (majoré de `× 1,15` si `>= 2` stratégies concordent) au lieu de leur somme brute, évitant le doublement accidentel de taille sur les mèches de panique.
2. ***Risk-Based Position Sizing* (`interpreter.ts`)** : pour toute nouvelle entrée en `paper` + `positionAware`, le notionnel maximal de décision est borné par `riskBudgetUsd / stopDistPct` avec `riskBudgetUsd = Math.max(2, portfolio.cash * 0.0006)` (`6 bps` du cash par Stop-Loss, soit `~6 $` sur `10 000 $`), réduisant automatiquement la taille lorsque l'ATR s'écarte.
3. **Filtre *Anti-Climax Chase* (`interpreter.ts`)** : bloque toute ouverture momentum (`breakout`, `ema-cross`) en `BUY` lorsque `rsi > 68` ou `close > emaSlow + 2,2 × atr`, et en `SELL` lorsque `rsi < 32` ou `close < emaSlow - 2,2 × atr`.

## Amendement 2026-11-25 (v9) — Ségrégation du collatéral Short, tolérance IEEE-754 de clôture, rollover UTC `00:00`, `realizedPnl` persisté & purge SQLite intégrale

### 1. Constat (audit complet post-`77899b4`)

1. **Résidu flottant IEEE-754 sur clôture** : lors d'une clôture intégrale `BUY` sur un `SHORT` ou `SELL` sur un `LONG`, `portfolio.positionQuantity + delta` peut valoir `±1e-16` au lieu de `0`. Dans `interpreter.ts` (`proposePortfolioRisk`), ce résidu de signe opposé était transmis brut, faisant échouer l'exemption de réduction dans `multiProductPortfolioMachine` lorsque le plafond consolidé ou la perte journalière est atteint.
2. **Ségrégation des produits de vente à découvert (`SHORT`)** : en comptabilité `paper` (`executePaperOrder`), vendre à découvert crédite `portfolio.cash` du produit de la vente (`+notional - fee`). Sans ségrégation, `portfolio.cash` gonfle artificiellement d'environ `2×` le notionnel short, doublant `riskBudgetUsd` si une augmentation short survenait et autorisant un sur-levier implicite dans `executePaperOrder`.
3. **Bascule UTC `00:00` inter-produits et orphelins SQLite (`trading-agent.ts`)** :
   - À `00:00 UTC`, dans `runPortfolio`, le produit #1 proposait son risque alors que l'orchestrateur consolidé portait encore les `dailyPnl` de la veille des produits #2 à #4.
   - `reportProductExposureFromState` valorisait l'exposition initiale sur `lastCycle.marketPrice` au lieu de `lastPaperMark.price`.
   - `persistCycle` purgeait `dodash_cycles` sans purger les lignes orphelines de `dodash_orders` ni borner les cycles `RISK_REJECTED` / `FAILED`.
4. **Perte du `realizedPnl` hors fenêtre SQL** : lorsque l'ordre d'ouverture sortait de la fenêtre `LIMIT 50` de `/pnl`, `previousPortfolio` devenait `null` et la clôture affichait `realizedPnl: null`, alors que `executePaperOrder` calcule déjà le `realizedPnl` exact à l'exécution.

### 2. Résolution pure

1. **Normalisation flottante à la clôture (`interpreter.ts` & `multi-product-portfolio.machine.ts`)** : toute quantité projetée `|projectedQuantity| <= 1e-12` est ramenée à `0` avant évaluation de l'exemption de réduction.
2. **Collatéral libre `SHORT` et équité marquée (`packages/paper-execution/src/index.ts` & `interpreter.ts`)** :
   - Dans `executePaperOrder` (`allowShort === true`, `side === "SELL"`), le collatéral libre disponible pour ouvrir ou accroître un `SHORT` est `freeCashForShort = portfolio.positionQuantity < 0 ? portfolio.cash - 2 * Math.abs(portfolio.positionQuantity) * price : portfolio.cash`.
   - Dans `interpreter.ts`, `freeCollateral` applique la même ségrégation pour `capitalAvailable`, et `riskBudgetUsd` est indexé sur l'équité marquée réelle (`portfolio.cash + portfolio.positionQuantity * last.close`).
3. **Persistance de `realizedPnl` sur `OrderSubmission` (`types.ts` & `trading-agent.ts`)** : `submitPaperOrder` enregistre `realizedPnl: execution.value.trade.closedQuantity > 0 ? execution.value.trade.realizedPnl : null` dans `execution_json`.
4. **Rollover UTC synchronisé & purge SQLite complète (`trading-agent.ts`)** :
   - Au début d'un réveil `runPortfolio`, chaque créneau recalcule sa fenêtre `resolveCycleDailyRiskStart` à `batchTriggeredAt` avant `reportProductExposureFromState` (qui lit `lastPaperMark?.price ?? lastCycle?.marketPrice ?? null`).
   - `persistCycle` borne également `RISK_REJECTED` et `FAILED` aux 400 plus récents et supprime les `dodash_orders` sans `cycle_id` parent.

### 3. Invariants additionnels

- **INV-AR8** : Un `SHORT` ouvert en `paper` immobilise son produit de vente plus `100 %` de marge initiale ; `executePaperOrder` rejette `INSUFFICIENT_CASH` dès que `openingShortQty * price + fee > freeCashForShort + cashTolerance`.
- **INV-AR9** : Toute clôture intégrale à `±1e-12` près est traitée comme `projectedQuantity === 0` dans la couture portefeuille.
- **INV-AR10** : Aucune ligne de `dodash_orders` ne survit sans cycle parent dans `dodash_cycles`.

### 4. Vérification requise

- `executePaperOrder` avec `allowShort: true` rejette l'empilement de `SHORT` au-delà du collatéral initial (`freeCashForShort`), tout en autorisant la couverture `BUY` d'un `SHORT` existant.
- Clôture avec résidu IEEE-754 (`0.1 + 0.2 - 0.3`) approuvée par `multiProductPortfolioMachine` même sous `CONSOLIDATED_DAILY_LOSS_LIMIT` / `CONSOLIDATED_GROSS_EXPOSURE_LIMIT`.
- `submitPaperOrder` persiste `realizedPnl` et `projectDashboardPnlHistory` le restitue même sans cycle d'ouverture dans la fenêtre.

## Amendement 2026-11-26 (v10) — Ancrage du Stop-Loss à l'entrée (`T+0`), borne post-entrée exacte, suppression effective du contre-EMA `0,4×`, exemption `guardExecutionPrice` sur clôture paper et cooldown adaptatif

### 1. Constat (forensique live 2026-11-26, 35 fills / 17 clôtures)

1. **Resserrement involontaire du Stop-Loss initial** : dans `resolvePaperPositionProtection`, `baseStop` était recalculé sur l'ATR courant et passé dans `Math.max(baseStop, trailingStop, carried.stopLossPrice)`. Toute baisse temporaire d'ATR après l'entrée étranglait définitivement le stop vers le plancher `50 bps` avant l'activation du trailing (`+75 bps`), provoquant des sorties prématurées à `50–54 bps`.
2. **Aveuglement de la 1re bougie `5m` post-entrée & retard d'initialisation de `paperProtection`** : une entrée au réveil `16:05:00.540` évalue la bougie `[16:00, 16:05)` ; la bougie suivante `[16:05, 16:10)` a `start = 16:05:00.000 < lastTradeAt`, si bien que `candle.start >= enteredAt` et `last.start > lastTradeAt` ignoraient les 5 premières minutes du trade (mèche TP et extrême trailing). De plus, `paperProtection` n'était pas initialisé dès `ORDER_CONFIRMED`.
3. **Résidu contre-EMA `0,4×`** : les branches `emaFast < emaSlow` (`BUY`) et `emaFast > emaSlow` (`SELL`) à `multiplier = 0.4` étaient restées actives dans `interpreter.ts`, générant `0` gain / `6` pertes (`-15,65 $`) sur la journée.
4. **Sûreté de clôture face à `guardExecutionPrice`** : en mode `paper`, un écart temporaire `> 200 bps` entre la clôture Hyperliquid et la quote Coinbase lors d'un flash-crash pouvait rejeter un ordre de clôture protecteur (`PAPER_STOP_LOSS`).
5. **Cooldown post-clôture fixe (`5 min`) et horloge non déterministe** : `300 000 ms` ne couvre qu'une seule bougie en `5m` et utilisait `Date.now()` au lieu de `artifacts.triggeredAt`.

### 2. Résolution pure

1. **Ancrage intégral de `stopLossPrice` et borne `candleClosedAt > enteredAt` (`models/paper-position-protection.ts`)** :
   - `PaperPositionProtectionInput` accepte `timeframeMs?: number`.
   - Tant que `peakGainBps < 75`, `stopLossPrice` conserve strictement `carried?.stopLossPrice ?? baseStop` (aucun resserrement sur baisse d'ATR). À partir de `peakGainBps >= 75`, `stopLossPrice` progresse de manière monotone vers `trailingStop`.
   - Une bougie `c` est considérée post-entrée si `duration > 0 ? c.start + duration > enteredAt : c.start >= enteredAt` (avec `duration = timeframeMs ?? delta(candles[0], candles[1])`). Lorsque `enteredAt === null`, aucune mèche n'est retenue (comportement conservateur sur `last.close`).
2. **Initialisation `paperProtection` dès `ORDER_CONFIRMED` & borne `isPostEntryCandle` (`interpreter.ts`)** :
   - Dès `ORDER_CONFIRMED` en `paper` `positionAware`, `paperProtection` est calculé immédiatement sur l'ATR et le `portfolio` post-fill (ou remis à `null` si `positionQuantity === 0`) et émis via `PAPER_PROTECTION_UPDATED`.
   - `isPostEntryCandle = input.lastTradeAt !== null && last.start + timeframeMs > input.lastTradeAt`.
3. **Suppression du contre-EMA `0,4×` & *RSI Hook* (`interpreter.ts`)** :
   - Pour `BUY` avec `emaFast < emaSlow` : bloqué (`null`), sauf `rsi-reversion` avec retournement haussier confirmé (`previousIndicators !== null && previousIndicators.rsi < 30 && ind.rsi > previousIndicators.rsi && last.close > last.open`).
   - Pour `SELL` avec `emaFast > emaSlow` : bloqué (`null`), sauf `rsi-reversion` avec retournement baissier confirmé (`previousIndicators !== null && previousIndicators.rsi > 70 && ind.rsi < previousIndicators.rsi && last.close < last.open`).
4. **Cooldown déterministe adapté au timeframe (`interpreter.ts`)** :
   - `nowMs = artifacts.triggeredAt` ; `postCloseCooldownMs = Math.max(risk.cooldownMs, isOneMinute ? 300_000 : timeframeMs * 3)` (`15 min` en `5m`).
5. **Exemption `guardExecutionPrice` sur clôture `paper` (`trading-effects.ts`)** :
   - En `executionMode === "paper"`, un ordre qui réduit ou clôture une position existante (`isPositionReducingOrder(intent, portfolio.positionQuantity)`) n'est pas bloqué par `guardExecutionPrice`. Les modes `live` et `perp` restent inchangés.
6. **Fenêtre `/pnl` équilibrée (`trading-agent.ts`)** :
   - `confirmedBudget = Math.floor(boundedLimit * 0.5)` (`25` ordres + `25` cycles récents sur `limit = 50`).

### 3. Invariants additionnels

- **INV-AR11** : Pour une position ouverte tant que `peakGainBps < 75`, une variation d'ATR (à la hausse comme à la baisse) ne modifie jamais `stopLossPrice`.
- **INV-AR12** : La première bougie clôturée strictement après `enteredAt` (`candle.start + timeframeMs > enteredAt`) est incluse dans `extremePrice` et éligible à `hitTpOnWick` ; la bougie d'entrée (`candle.start + timeframeMs <= enteredAt`) reste exclue.
- **INV-AR13** : En mode `paper`, un ordre réduisant une position n'est jamais rejeté par `guardExecutionPrice`.

### 4. Vérification requise

- `resolvePaperPositionProtection` : une baisse d'ATR de `1,0` à `0,1` sous `peakGainBps < 75` laisse `stopLossPrice` identique ; une bougie `5m` `[16:05, 16:10)` après `enteredAt = 16:05:08` est incluse dans `extremePrice`, contrairement à la bougie d'entrée `[16:00, 16:05)`.
- `runTradingCycle` en `paper` `positionAware` : `paperProtection` est peuplé dès le cycle `ORDER_CONFIRMED` d'ouverture et remis à `null` à la clôture ; une ouverture `BUY` avec `emaFast < emaSlow` sans *RSI hook* est bloquée ; un `5m` post-clôture bloque pendant `15 min` (`3 × 5m`).
- `trading-effects` : en mode `paper`, une clôture (`SELL` sur `LONG` ou `BUY` sur `SHORT`) passe même si la quote Coinbase diverge de `> 200 bps` ou échoue, tandis qu'une ouverture reste bloquée.

## Amendement 2026-11-30 (v11) — Trailing progressif 2 paliers (`5m`), calibration TP `105 bps / 2,5× ATR`, tampon + pente `EMA 60`, alignement leader `BTC-USD`, filtrage `ema-cross` mou et *Anti-Climax* `5m`

### 1. Constat & Preuve empirique (ablation sur `1 200` bougies réelles `5m` Hyperliquid × 4 paires)

Sur la fenêtre complète de la campagne `5m` (`BTC`, `ETH`, `SOL`, `XRP`), l'étude d'ablation met en évidence :
1. **Érosion des gagnants entre `+60 bps` et `+150 bps`** : 6 gagnants sur 7 montent à `+75–110 bps`, échouent sous le TP lointain (`150 bps / 3,5× ATR`), et rendent `40 bps` + `8 bps` de frais `MARKET` au Trailing Stop.
2. **Fausse piste `WICK_SL` écartée par backtest** : déclencher les Stop-Loss sur mèche intra-5m dégrade l'espérance de `-26,32 $` (`WR` chute de `51,2 %` à `44,0 %`) par chasse aux stops avant rebond ; le déclenchement sur clôture `5m` est conservé.
3. **Hachage autour d'une `EMA 60` plate & désalignement altcoins vs `BTC-USD`** : `ETH` perdait `-31,90 $` en croisant sans pente autour d'`EMA 60`, et `SOL`/`ETH` ouvraient à contre-tendance directe de `BTC-USD`.
4. **Gain mesuré du pack `v11`** : sur les mêmes `1 200` bougies `5m` × 4 paires, le passage de `v10` à `v11` fait passer le PnL net de **`-32,14 $` (`PF 0,80`, `WR 51,2 %`, `MaxDD 0,136 %`)** à **`+26,70 $` (`+58,84 $` d'amélioration, `PF 1,33`, `WR 59,2 %`, `MaxDD 0,055 %`, frais `-44 %`)**.

### 2. Résolution pure

1. **Trailing Stop progressif 2 paliers sur `>= 5m` (`models/paper-position-protection.ts`)** :
   - Lorsque `duration >= 300_000` (`FIVE_MINUTE` et au-delà) :
     - **Palier 1 (`60 <= peakGainBps < 90`)** : plancher verrouillé `+22 bps` (`averagePrice * 1.0022` en `LONG` / `0.9978` en `SHORT`), recul `Math.max(atr * 1.25, extremePrice * 0.0032)`.
     - **Palier 2 (`peakGainBps >= 90`)** : plancher verrouillé `+55 bps` (`averagePrice * 1.0055` / `0.9945`), recul resserré à `Math.max(atr * 1.0, extremePrice * 0.0025)`.
   - En `< 5m` (`ONE_MINUTE`), le palier `V5B` (`>= 75 bps`, recul `max(1.5× ATR, 40 bps)`, plancher `+10 bps`) reste inchangé.
2. **Plafond effectif `Take-Profit` `5m` (`105 bps / 2,5× ATR`) (`interpreter.ts`)** :
   - En `timeframe === "FIVE_MINUTE"`, le profil transmis à `resolvePaperPositionProtection` borne `takeProfitBps` à `Math.min(risk.takeProfitBps, 105)` et `atrTakeProfitMultiple` à `Math.min(risk.atrTakeProfitMultiple, 2.5)` afin de capturer les impulsions en `LIMIT` maker (`1 bps`, `0` slippage).
3. **Tampon `15 bps` et pente sur `trendEma` (`interpreter.ts`)** :
   - En `>= 5m`, `trendBull` requiert `last.close >= trendEma * 1.0015 && trendEma >= prevTrendEma` et `trendBear` requiert `last.close < trendEma * 0.9985 && trendEma <= prevTrendEma` (zone neutre morte de `±15 bps` autour de `EMA 60` ; comportement `1m` inchangé).
4. **Alignement leader `BTC-USD` sans I/O (`trading-agent.ts` & `interpreter.ts`)** :
   - `TradingCycleInput` accepte `leaderIndicators?: IndicatorSnapshot | null`, renseigné dans `runProductCycleExecution` par `session.products["BTC-USD"]?.previousIndicators` lorsque `productId !== "BTC-USD"`.
   - Sur un altcoin (`productId !== "BTC-USD"`), toute nouvelle ouverture `BUY` est bloquée si `leader.emaFast < leader.emaSlow && leader.rsi < 48`, et toute ouverture `SELL` si `leader.emaFast > leader.emaSlow && leader.rsi > 52`.
5. **Filtre `ema-cross` isolé sous `ADX < 18` & *Anti-Climax* `5m` (`RSI 66/34`, `1,95× ATR`) (`interpreter.ts`)** :
   - En `>= 5m`, un signal `ema-cross` non confirmé par une seconde stratégie concordante est ignoré lorsque `ind.trendStrength < 18`.
   - En `>= 5m`, les seuils *Anti-Climax Chase* passent à `rsi > 66` / `< 34` et `±1,95 × atr` (`68/32` et `±2,2 × atr` conservés en `1m`).

### 3. Invariants additionnels

- **INV-AR14** : En `>= 5m`, le stop progressif ne peut jamais reculer lors du franchissement du palier 1 (`60 bps`) au palier 2 (`90 bps`).
- **INV-AR15** : Le filtre leader `BTC-USD` ne consulte que le snapshot mémoire déjà persisté (`previousIndicators`), sans aucun appel réseau additionnel, et n'entrave jamais une clôture de position ouverte.

### 4. Vérification requise

- `resolvePaperPositionProtection` en `5m` (`timeframeMs: 300_000`) : active le palier 1 à `+65 bps` (plancher `+22 bps`) puis resserre au palier 2 à `+95 bps` (plancher `+55 bps`), tout en laissant le mode `1m` inchangé.
- `runTradingCycle` en `5m` avec `leaderIndicators` baissier (`emaFast < emaSlow`, `rsi = 42`) : bloque l'ouverture `BUY` d'un altcoin (`SOL-USD`) sans bloquer la clôture d'une position existante.

## Amendement 2026-12-02 (v12) — Filtre anti-fakeout `breakout` (`corps >= 65 %`, `+0,12× ATR`, `ADX >= 18`), sortie anticipée `PAPER_LEADER_REVERSAL` (`BTC-USD`), *Time-Decay Stop* `16b/24b` et seuil `ema-cross` `ADX >= 22`

### 1. Constat & Preuve empirique (`1 250` bougies `5m` Hyperliquid × 4 paires, dont `48 h` live post-`v11`)

Sur la fenêtre `28 nov. 02:25 UTC → 2 déc. 10:35 UTC` (`4,34 jours`), l'attribution par stratégie et motif de sortie met en évidence :
1. **Concentration des pertes sur les fausses cassures `breakout` (`-43,41 $` contre `+3,97 $` sur `ema-cross`)** : en `5m`, `breakout` déclenche sur un simple dépassement d'un tick suivi d'une mèche de rejet ou sous faible `ADX`, générant `-140,47 $` de `PAPER_STOP_LOSS`.
2. **Exposition passive des altcoins ouverts lors d'un retournement franc de `BTC-USD`** : un `SHORT` altcoin déjà ouvert subit passivement un retournement haussier fort de `BTC-USD` jusqu'à son plein Stop-Loss `MARKET`.
3. **Fausse piste `LOSS_CD` écartée par backtest** : allonger le cooldown après pertes consécutives (`15m → 30m → 60m`) dégrade le PnL net de `-37,21 $` à `-44,46 $` en faisant manquer la cassure directionnelle de sortie de range ; le cooldown réactif de `3` bougies (`15 min`) est conservé.
4. **Gain mesuré du pack `v12` (`C5`)** :
   - Sur `4,34 jours` (`1 250` barres × 4 paires) : de **`-37,21 $` (`PF 0,72`, `WR 48,4 %`, `MaxDD 0,149 %`, frais `20,98 $`)** à **`+17,44 $` (`+54,65 $` de swing net, `PF 1,24`, `WR 53,5 %`, `MaxDD 0,078 %`, frais `-48 %` à `10,90 $`, Stop-Loss `-63 %`)**.
   - Sur les `48 h` live post-`v11` (`576` barres) : de **`-39,19 $` (`PF 0,63`)** à **`+5,85 $` (`+45,04 $` de swing net, `PF 1,07`)**, avec `breakout` (`+3,33 $`) et `ema-cross` (`+0,29 $`) tous deux positifs et `100 %` des `PAPER_TAKE_PROFIT` préservés.

### 2. Résolution pure

1. **Filtre qualité `breakout` et relèvement `ADX` `ema-cross` en `>= 5m` (`interpreter.ts`)** :
   - En `!isOneMinute`, un signal `breakout` d'ouverture requiert simultanément :
     - `ind.trendStrength >= 18` ;
     - une clôture directionnelle franche dans le tiers extrême de la bougie (`closePos >= 0.65` en `BUY`, `closePos <= 0.35` en `SELL`, où `closePos = barRange > 0 ? (last.close - last.low) / barRange : 0.5`) ;
     - lorsque `atrVal > 0` et `candles.length >= 21`, une marge de dépassement d'au moins `0,12 × atrVal` au-delà du plus haut (`BUY`) ou plus bas (`SELL`) des `20` bougies précédentes (`candles.slice(-21, -1)`).
   - En `!isOneMinute`, le seuil `ind.trendStrength` requis pour un `ema-cross` non confirmé passe de `18` à `22`.
2. **Sortie anticipée `PAPER_LEADER_REVERSAL` sur retournement fort de `BTC-USD` (`interpreter.ts`)** :
   - En `!isOneMinute`, pour une position ouverte sur un altcoin (`productId !== "BTC-USD"`), lorsque ni le Stop-Loss ni le Take-Profit ne sont déclenchés sur la bougie courante et que `leaderIndicators` (`BTC-USD`) porte `plusDi` et `minusDi` finis avec :
     - face à un `LONG` : `leader.emaFast < leader.emaSlow && leader.rsi <= 42 && leader.minusDi > leader.plusDi * 1.25` ;
     - face à un `SHORT` : `leader.emaFast > leader.emaSlow && leader.rsi >= 58 && leader.plusDi > leader.minusDi * 1.25` ;
     l'interpréteur émet un signal de clôture intégrale `reasonCode: "PAPER_LEADER_REVERSAL"` exécuté sans forcer `MARKET` (`LIMIT_PASSIVE` lorsque configuré).
3. ***Time-Decay Stop* 2 paliers sur positions stagnantes en `>= 5m` (`models/paper-position-protection.ts`)** :
   - En `duration >= 300_000` et `peakGainBps < 38`, la distance initiale de Stop-Loss est resserrée de manière monotone à `0,70×` dès `16` bougies post-entrée (`>= 80 min` en `5m`), puis à `0,45×` dès `24` bougies post-entrée (`>= 120 min` en `5m`).

### 3. Invariants additionnels

- **INV-AR16** : Le resserrement temporel (*Time-Decay Stop*) est strictement monotone (ne desserre jamais `anchoredStop`), ne s'active qu'en `duration >= 300_000` après `>= 16` bougies post-entrée sous `peakGainBps < 38`, et laisse intact `INV-AR11` avant `16` bougies.
- **INV-AR17** : `PAPER_LEADER_REVERSAL` est strictement subordonné à `PAPER_TAKE_PROFIT`, `PAPER_TRAILING_STOP` et `PAPER_STOP_LOSS` (un TP ou SL touché sur la même bougie conserve sa priorité et son mode d'exécution), ne s'applique jamais à `BTC-USD` lui-même, et reste inerte si `leaderIndicators` est absent.
- **INV-AR18** : Le filtre anti-fakeout `breakout` ne s'applique qu'aux nouvelles ouvertures en `>= 5m` (`portfolio.positionQuantity === 0 && !isOneMinute`) ; aucune clôture ni suite `ONE_MINUTE` n'est affectée.

### 4. Vérification requise

- `resolvePaperPositionProtection` en `5m` (`timeframeMs: 300_000`) avec `peakGainBps < 38` : conserve le stop initial à `10` bougies, le resserre à `0,70×` à `16` bougies et à `0,45×` à `24` bougies (en `LONG` comme en `SHORT`), sans jamais le desserrer si l'ATR bondit ensuite.
- `runTradingCycle` en `5m` : rejette une ouverture `breakout` à mèche de rejet (`closePos < 0,65` en `BUY`) ou marge `< 0,12× ATR`, tout en autorisant une cassure franche (`closePos >= 0,65`, `>= +0,12× ATR`, `ADX >= 18`).
- `runTradingCycle` en `5m` sur un altcoin (`XRP-USD`) en position `SHORT` ouverte : déclenche une clôture `BUY` `PAPER_LEADER_REVERSAL` en `LIMIT` passive lorsque `BTC-USD` bascule en impulsion haussière forte (`emaFast > emaSlow`, `rsi >= 58`, `plusDi > minusDi * 1,25`).

## Amendement 2026-12-05 (v13 — N8) — Assouplissement contrôlé de l'*Anti-Climax* en cascade directionnelle forte (`ADX >= 36`, `DI >= 1,7×`)

### 1. Constat & Preuve empirique (`1 624` bougies `5m` Hyperliquid × 4 paires / `5,64 jours`)

1. **Blocage offensif observé en production lors du krach du `2026-12-03` (`-14,4 %` intraday sur `BTC-USD`)** : pendant `9` heures de baisse directionnelle continue (`58 658 $ → 50 823 $`), le `RSI` `5m` est demeuré entre `18` et `33`, amenant le plafond *Anti-Climax* fixe (`rsi < 34 || close < emaSlow - 1,95 × atr`) à bloquer `100 %` des entrées `SHORT` de continuation.
2. **Validation multi-régime et stabilité de plateau (`N1..N8`)** : sur `1 624` bougies `5m` × 4 paires scindées entre régime haché (`28 nov. → 2 déc.`, `1 250` barres) et régime krach (`2 déc. 11:10 → 3 déc. 17:45`, `370` barres), l'ensemble du voisinage `ADX ∈ [33, 38]`, `DI ∈ [1,5×, 1,7×]` surperforme `v12`. La variante `N8` (`ADX >= 36`, `DI >= 1,7×` → `RSI 76/24`, `2,8× ATR`, taille nominale `1,0×` dans la zone étendue) fait passer :
   - **Fenêtre complète (`5,64 j`)** : de **`+14,49 $` (`PF 1,13`, `WR 51,8 %`, `MaxDD 0,078 %`)** à **`+47,89 $` (`+33,40 $` net, `PF 1,42`, `WR 54,3 %`, `MaxDD 0,067 %`)**, avec les **4 paires positives** (`BTC +8,29 $`, `ETH +21,65 $`, `SOL +8,50 $`, `XRP +5,82 $`).
   - **Sous-fenêtre Range / Chop (`4,34 j`)** : de `+16,23 $` à **`+27,36 $`** (`PF 1,33`).
   - **Sous-fenêtre Live `v12` + Krach (`30,5 h`)** : de `-5,79 $` (`PF 0,57`) à **`+16,49 $`** (`+22,28 $` de swing, `PF 1,50`, `MaxDD 0,043 %` inchangé).
   - **Rejet documenté de `adx >= prevAdx` (`R3`)** : en pleine cascade (`ADX = 42–55`), la respiration d'une bougie à l'autre filtrait `80 %` des continuations gagnantes (`-3,25 $` vs `+16,49 $`).

### 2. Résolution pure (`interpreter.ts`)

En `!isOneMinute` (`>= 5m`) :
1. **Détection d'impulsion directionnelle forte (`N8`)** :
   - `isStrongBullCascade = ind.plusDi !== undefined && ind.minusDi !== undefined && ind.trendStrength >= 36 && ind.plusDi > ind.minusDi * 1.7 && ind.emaFast > ind.emaSlow` ;
   - `isStrongBearCascade = ind.minusDi !== undefined && ind.plusDi !== undefined && ind.trendStrength >= 36 && ind.minusDi > ind.plusDi * 1.7 && ind.emaFast < ind.emaSlow`.
2. **Bornes *Anti-Climax* conditionnelles** :
   - En `BUY` : `climaxRsiHigh = isStrongBullCascade ? 76 : 66`, `climaxAtrBull = isStrongBullCascade ? 2.8 : 1.95` (contre `68` et `2.2` en `1m`).
   - En `SELL` : `climaxRsiLow = isStrongBearCascade ? 24 : 34`, `climaxAtrBear = isStrongBearCascade ? 2.8 : 1.95` (contre `32` et `2.2` en `1m`).
   - Lorsqu'un signal momentum (`breakout` ou `ema-cross`) n'est admis que grâce à cette extension (`ind.rsi > 66` ou `> emaSlow + 1,95 × atr` en `BUY` ; `ind.rsi < 34` ou `< emaSlow - 1,95 × atr` en `SELL`), son `multiplier` reste nominal (`1,0×`) sans appliquer le sur-pondérateur `1,15×`.

### 3. Invariant additionnel

- **INV-AR19** : En dehors d'une impulsion confirmée (`ADX < 36` ou `DI <= 1,7×` ou `EMA9/21` non alignées) ainsi qu'en `ONE_MINUTE`, les bornes *Anti-Climax* et multiplicateurs de taille restent strictement identiques à `v12` ; dans la zone étendue (`66 < RSI <= 76` ou `24 <= RSI < 34`, `1,95× < extension <= 2,8× ATR`), le multiplicateur d'exposition n'excède jamais `1,0×` et tout `RSI > 76` / `< 24` ou extension `> 2,8× ATR` demeure bloqué.

### 4. Vérification requise

- `runTradingCycle` en `5m` sur cascade baissière forte (`ADX >= 36`, `minusDi > plusDi * 1,7`, `emaFast < emaSlow`, `24 <= RSI < 34`) : autorise l'ouverture `SELL` d'un signal momentum alors qu'elle était bloquée sous `ADX < 36`, tout en continuant de bloquer une capitulation extrême (`RSI < 24` ou `< emaSlow - 2,8 × ATR`).

## Amendement 2026-12-08 (v14 — P3) — Vraie pente macro `EMA 60` sur `6` bougies (`30 min`) avec bypass cascade `v13` et plafond d'étirement anti-boîte (`<= 60 bps` sous `ADX < 32`)

### 1. Constat & Preuve empirique (`3 027` bougies `5m` Hyperliquid × 4 paires / `10,5 jours` sur 4 régimes)

1. **Tautologie algébrique du test de pente `EMA 60` sur `1` bougie (`t - 1`)** : par définition d'une moyenne exponentielle ($\text{EMA}_t - \text{EMA}_{t-1} = \frac{k}{1-k}(\text{close}_t - \text{EMA}_t)$), dès que `last.close > trendEma * 1,0015`, la pente sur `1` bougie est mathématiquement positive même lorsque l'`EMA 60` baisse sur `30–60 min` (cause directe de 4 des 6 faux départs `BTC`/`SOL` du `2026-12-08`, où la pente `30 min` valait `-3,6` à `-4,3 bps` contre une pente `1` barre positive).
2. **Entrées momentum au plafond d'une boîte de compression (`BTC 05:45` & `SOL 05:00`)** : sous `ADX < 32`, des signaux `breakout`/`ema-cross` déjà étirés à `+81..+84 bps` de l'`EMA 60` entraient au sommet d'un range de `5 h` (`< 200 bps`), sans espace résiduel vers un TP à `+105 bps`.
3. **Validation empirique sur `10,5 jours` (`28 nov. → 8 déc.`) et rejet de `Kaufman ER(20)`** :
   - Le filtre `Kaufman ER(20)` est écarté sur preuve chiffrée (`+22,16 $ → +5,25 $`, retard à la 1re bougie de sortie de range).
   - Le pack **`P3` (`v14`)** multiplie le PnL net `10,5 j` par **`× 4,9`** : de **`+22,16 $` (`173` trades, `WR 56,1 %`, `PF 1,07`, `MaxDD 0,142 %`, frais `50,54 $`)** à **`+109,16 $` (`+87,00 $` net, `105` trades, `WR 61,9 %`, `PF 1,70`, `MaxDD 0,088 %` `-38 %`, frais `27,37 $` `-46 %`)**, en améliorant **simultanément les 4 régimes** :
     - `R1` Range/Chop : `+27,31 $ → +38,52 $` ;
     - `R2` Krach `-27 %` : `-7,44 $ → +19,45 $` ;
     - `R3` Rebond `+8,2 %` : `+37,65 $ → +73,18 $` ;
     - `R4` Boîte du `8 déc.` : `-27,62 $ → -17,28 $` (`BTC-USD` global : `-35,67 $ → +24,64 $`, `ETH +55,00 $`, `XRP +31,66 $`).

### 2. Résolution pure (`interpreter.ts`)

En `!isOneMinute` (`>= 5m`), lorsque `candles.length >= 60` :
1. **Pente `EMA 60` sur `6` bougies (`30 min`) avec bypass cascade `v13`** :
   - Calculer la série `EMA 60` sur la fenêtre `candles` pour extraire `trendEma` (`t`), `prevTrendEma` (`t - 1`) et `lag6TrendEma` (`t - 6`).
   - En `BUY`, la référence de pente est `prevTrendEma` si `isStrongBullCascade` (`ADX >= 36`, `plusDi > minusDi * 1,7`, `emaFast > emaSlow`), sinon `lag6TrendEma` ; l'ouverture est bloquée si `trendEma < slopeRefBuy`.
   - En `SELL`, la référence de pente est `prevTrendEma` si `isStrongBearCascade` (`ADX >= 36`, `minusDi > plusDi * 1,7`, `emaFast < emaSlow`), sinon `lag6TrendEma` ; l'ouverture est bloquée si `trendEma > slopeRefSell`.
2. **Plafond d'étirement anti-boîte sous `ADX < 32`** :
   - Définir `distFromTrendEmaBps = (Math.abs(last.close - trendEma) / trendEma) * 10_000`.
   - Lorsque `ind.trendStrength < 32 && distFromTrendEmaBps > 60`, tout signal d'ouverture momentum (`breakout` ou `ema-cross`) est ignoré.

### 3. Invariants additionnels

- **INV-AR20** : En `>= 5m` hors cascade `v13` (`ADX < 36` ou `DI <= 1,7×`), une mèche isolée au-dessus (resp. en dessous) d'une `EMA 60` dont la pente sur `6` bougies (`30 min`) reste négative (resp. positive) ne peut jamais déclencher d'ouverture ; en cascade confirmée `v13`, le bypass sur `1` bougie préserve la réactivité sur retournement en V.
- **INV-AR21** : En `>= 5m` sous `ADX < 32`, aucun signal momentum (`breakout` ou `ema-cross`) ne peut ouvrir de position à plus de `60 bps` d'écart de `trendEma` ; `rsi-reversion`, les clôtures de positions ouvertes et l'horizon `ONE_MINUTE` restent intacts.

### 4. Vérification requise

- `runTradingCycle` en `5m` (`>= 65` bougies) : bloque un `BUY` `breakout` au-dessus de `EMA 60 * 1,0015` lorsque `trendEma < lag6TrendEma` (pente `30 min` encore baissière sous `ADX < 36`), mais l'autorise dès que la pente `30 min` est positive (ou en cascade `ADX >= 36, DI > 1,7×`).
- `runTradingCycle` en `5m` (`>= 65` bougies) sous `ADX < 32` : bloque une ouverture momentum étirée à `> 60 bps` de `EMA 60`, tout en autorisant une cassure proche de `EMA 60` (`<= 60 bps`).

## Amendement 2026-12-19 — P0.4, rétention INV-AR10 et horloges

Le parent ORDER_PENDING reste durable, non achevé et exclu des purges avec son ordre, sa réservation et ses preuves, y compris en rapprochement ou en échec non résolu. Le réveil règle ce parent avant la nouvelle décision, même sur doublon de clôture. À la confirmation NEXT_PRIMARY_CLOSE, vérifier executedAt = T+D et appliquer lastTradeAt à cette date, jamais à la date de réveil. Conserver la garde existante pour IMMEDIATE et MARKET. Une écriture de reprise ne remplace pas une issue terminale. Ne purger ensemble que les faits résolus selon les règles de rétention.

Vérification requise : PR2, PR4 et PR5, dont reprise avant sauvegarde du livre, lecture des anciennes lignes et purge sous pression. Voir [contrat et essais PR1–PR5](paper-passive-order.md).
