# DoDash · Campagne comparative d’optimisation du paper trading (15 décembre 2026)

**Verdict : ne pas relever le levier de risque (`riskBudgetEquityRatio`) sur l’intraday en l’état. Aucune variante `15m` ou `1h` de la politique actuelle ne franchit la porte OOS (`PF = 0,30` à `0,74`). De plus, même à `50 bps` de budget de risque, le dimensionnement reste bloqué vers `540–815 $` par le second verrou `targetSignalNotional × confidence`. Sur 5,6 ans d’historique Hyperliquid, seule la politique `target-exposure` (P7 daily) engage le capital (`35–43 %` d’exposition moyenne) avec une espérance nette positive (`+101 %` à `+127 %`).**

Étude en lecture seule suivant le protocole figé [models/paper-optimization-campaign.md](../../models/paper-optimization-campaign.md) et sa revue [models/paper-optimization-campaign.review.md](../../models/paper-optimization-campaign.review.md). Aucune configuration live, machine XState de trading ni Worker Cloudflare n’a été modifié.

---

## 1. Pourquoi les 40 000 $ ne travaillent pas : double verrou découvert

L’audit du code (`strategy-registry.ts`, `breakout.ts`, `ema-cross.ts`, `allocator.ts`, `paper-signal-policy.ts`) et le test de sensibilité OOS montrent que la faible taille des positions (`~623 $` en `5m`, `6,2 %` d’une poche de `10 000 $`) provient de **deux plafonds indépendants** :

1. **Verrou 1 — Budget de risque (`riskBudgetEquityRatio = 0.0006`) :** limite le risque par trade à `6 bps` de l’équité (`~6 $` par stop-loss), soit `~600–850 $` de notionnel pour un stop autour de `0,7–1,0 %`.
2. **Verrou 2 — Sizing du signal (`targetSignalNotional = 4 000 $ × confidence` calibrée `POWER_QUARTER`) :** `breakout` calcule `confidence = |close - boundary| / boundary` et `ema-cross` calcule `|emaFast - emaSlow| / emaSlow`. Sur une cassure ou un croisement EMA, ces valeurs brutes valent typiquement `0,0001` à `0,003` (`1` à `30 bps`), soit `0,10` à `0,23` après exposant `1/4` (`POWER_QUARTER`). Multiplié par `4 000 $` dans `allocateSignals`, l’ordre demandé atteint rarement plus de `400–850 $`.

**Preuve empirique (sensibilité OOS) :** en relevant `riskBudgetEquityRatio` de `6 bps` à `50 bps` (`50 $` de risque/trade) et `maxDecisionNotional` à `5 000 $`, le notionnel d’entrée moyen en `15m`/`1h` plafonne entre **`539 $` (`5,4 %`) et `813 $` (`8,1 %`)**, et devient strictement identique entre `30 bps` et `50 bps` sur `A1_15M_NO_BRK` et `A2_1H_NO_BRK`.

---

## 2. Données collectées et reproductibilité

Bougies `candleSnapshot` Hyperliquid alignées sur les 4 actifs (`BTC-USD`, `ETH-USD`, `SOL-USD`, `XRP-USD`), sans trou ni doublon (`validateMarketDataIntegrity`). Manifeste et empreintes dans [evidence-paper-optimization-2026-12-15/datasets-manifest.json](evidence-paper-optimization-2026-12-15/datasets-manifest.json) :

| Horizon | `intervalMs` | Bougies communes | Fenêtre UTC | Découpage IS / OOS |
| --- | ---: | ---: | --- | --- |
| `FIVE_MINUTE` | 300 000 | 4 999 | `2026-11-28T04:50Z → 2026-12-15T13:25Z` | Fenêtre récente (`4 799` barres actives après warmup `200`) |
| `FIFTEEN_MINUTE` | 900 000 | 4 999 | `2026-10-24T11:30Z → 2026-12-15T13:15Z` | IS `2 879` barres (`→ 2026-11-25`) · OOS `1 920` barres (`2026-11-25 → 12-15`) |
| `ONE_HOUR` | 3 600 000 | 4 999 | `2026-05-21T06:00Z → 2026-12-15T13:00Z` | IS `2 879` barres (`→ 2026-09-26`) · OOS `1 920` barres (`2026-09-26 → 12-15`) |
| `ONE_DAY` | 86 400 000 | 2 276 | `2020-09-21T00:00Z → 2026-12-15T00:00Z` | Évaluation P7 après warmup `240 j` : `2 037 j` (`2021-05-18 → 12-15`) |

Reproduction locale (hors réseau, après `pnpm build`) :

```sh
node --experimental-strip-types packages/backtest/scripts/paper-optimization-campaign.ts
```

---

## 3. Bras A — Comparaison `5m` vs `15m` / `1h` (`NEXT_PRIMARY_CLOSE`, 40 000 $)

Toutes les variantes ci-dessous (sauf `A0_5M_LEGACY`) utilisent `NEXT_PRIMARY_CLOSE`, le leader `BTC-USD` synchronisé sur `candle.start`, les indicateurs live Wilder / EMA 9-21 et les coûts Hyperliquid (`6 bps` taker, `1 bp` maker, `2 bps` slippage). Le Sharpe `sh365` est projeté via `projectSharpe(..., { kind: "CALENDAR_365", intervalMs })`.

### 3.1 Fenêtre récente `5m` (`2026-11-28 → 2026-12-15`, `n = 4 799`, B&H `-19,25 %` / `-7 700,74 $`)

| Variante | PnL net | Rendement | Clôtures | Win rate | PF | Max DD | Sharpe 365 | Limites (fill / exp / cancel) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `A0_5M_LEGACY` (contrôle) | +88,26 $ | +0,22 % | 166 | 56,6 % | 1,32 | 0,17 % | 6,03 | n/a |
| `A0_5M_LIVE` (référence) | **+66,55 $** | **+0,17 %** | 166 | 56,0 % | **1,24** | 0,18 % | 4,48 | 205 / 13 / 22 |
| `A0_5M_NO_TP_CAP` | +64,35 $ | +0,16 % | 166 | 56,0 % | 1,23 | 0,18 % | 4,33 | 204 / 12 / 19 |
| `A0_5M_NO_BRK` | +39,44 $ | +0,10 % | 65 | 60,0 % | **1,55** | **0,08 %** | 4,96 | 74 / 10 / 7 |

- **Effet `NEXT_PRIMARY_CLOSE` :** la résolution réaliste à la clôture suivante réduit le PnL simulé de **−24,6 %** (`+88,26 $ → +66,55 $`) en raison de `13` limites expirées et `22` limites annulées par `PRIOR_STOP`.
- **Parité avec le live sur le sous-segment 10–13 déc. :** sur les créneaux de la version déployée le 10 déc. à 16 h 50 (`15:50 UTC`), `A0_5M_LIVE` donne **`−30,95 $`** sur `26` clôtures jusqu’au 13 déc. (`12:05 UTC`) — quasi identique aux **`−30,01 $`** (`28` clôtures) observés en production dans [analyse-paper-session-2026-12-13.md](analyse-paper-session-2026-12-13.md), puis remonte à `−10,99 $` au 15 déc. (`13:25 UTC`) après `+81,92 $` gagnés entre le 29 nov. et le 10 déc.
- **Plafond TP `105 bps` :** le désactiver (`A0_5M_NO_TP_CAP`) ne change pratiquement rien (`+64,35 $`), le trailing multi-minute (`+60 bps`) et les sorties anticipées coupant les positions avant `150 bps`.
- **Retrait de `breakout` (`A0_5M_NO_BRK`) :** divise les transactions par `2,5`, améliore le PF à `1,55` et divise le drawdown par deux (`0,08 %`), mais réduit le profit brut sur cette courte fenêtre.

### 3.2 Horizons `15m` et `1h` : IS vs OOS (porte OOS figée)

| Variante | Fenêtre | PnL net | Clôtures | Win rate | PF | Max DD | Sharpe 365 | Porte OOS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `A1_15M_DEFAULT` | IS (`30 j`) | −140,01 $ | 95 | 38,9 % | 0,49 | 0,36 % | −9,00 | — |
| `A1_15M_DEFAULT` | **OOS (`20 j`)** | **−119,45 $** | 61 | 36,1 % | **0,35** | 0,32 % | **−10,27** | **Échec** |
| `A1_15M_NO_BRK` | IS (`30 j`) | −49,35 $ | 44 | 38,6 % | 0,50 | 0,15 % | −6,12 | — |
| `A1_15M_NO_BRK` | **OOS (`20 j`)** | **−52,78 $** | 30 | 40,0 % | **0,30** | 0,14 % | **−6,42** | **Échec** |
| `A2_1H_DEFAULT` | IS (`120 j`) | +3,65 $ | 105 | 52,4 % | 1,01 | 0,18 % | +0,08 | — |
| `A2_1H_DEFAULT` | **OOS (`80 j`)** | **−37,10 $** | 61 | 50,8 % | **0,74** | 0,15 % | **−1,86** | **Échec** |
| `A2_1H_NO_BRK` | IS (`120 j`) | −50,23 $ | 27 | 33,3 % | 0,31 | 0,15 % | −3,29 | — |
| `A2_1H_NO_BRK` | **OOS (`80 j`)** | **−28,40 $** | 27 | 51,9 % | **0,61** | 0,08 % | **−2,18** | **Échec** |
| `A2_1H_SPOT_NO_BRK` | **OOS (`80 j`)** | **−13,84 $** | 8 | 62,5 % | **0,51** | 0,07 % | **−1,66** | **Échec** |

Benchmarks Buy-and-Hold 4 paires sur ces fenêtres : `15m OOS` **`−17,65 %` (`−7 061,22 $`)** ; `1h IS` **`+29,06 %` (`+11 623,73 $`)** ; `1h OOS` **`−49,50 %` (`−19 798,65 $`)**.

**Diagnostic :** la politique `paperSignalPolicy` (trailing dès `+60 bps`, sortie anticipée à `+45 bps`, `boxStretchMaxBps = 60`, `trendEmaBufferBps = 15`) a été conçue pour du `5m`. Appliquée telle quelle à du `15m` ou `1h` où une seule bougie bouge souvent de `60–150 bps`, elle coupe les gagnants dans le bruit et bloque les entrées en tendance, générant des PF `< 1` en IS comme en OOS.

---

## 4. Étape 3 — Sensibilité de `riskBudgetEquityRatio` en OOS (`15m` et `1h`)

| Variante OOS | Ratio SL (`bps`) | Plafond `maxDecisionNotional` | Notionnel entrée moy. | PnL OOS | PF | Max DD | Sharpe 365 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `A1_15M_DEFAULT` | 6 | 2 500 $ | 505 $ (5,0 %) | −119,45 $ | 0,35 | 0,32 % | −10,27 |
| `A1_15M_DEFAULT` | 15 | 5 000 $ | 728 $ (7,3 %) | −143,14 $ | 0,46 | 0,40 % | −7,05 |
| `A1_15M_DEFAULT` | 30 | 5 000 $ | 770 $ (7,7 %) | −161,59 $ | 0,47 | 0,44 % | −7,06 |
| `A1_15M_DEFAULT` | 50 | 5 000 $ | 778 $ (7,8 %) | −184,45 $ | 0,43 | 0,50 % | −7,80 |
| `A2_1H_DEFAULT` | 6 | 2 500 $ | 433 $ (4,3 %) | −37,10 $ | 0,74 | 0,15 % | −1,86 |
| `A2_1H_DEFAULT` | 15 | 5 000 $ | 669 $ (6,7 %) | −70,81 $ | 0,70 | 0,23 % | −1,92 |
| `A2_1H_DEFAULT` | 30 | 5 000 $ | 801 $ (8,0 %) | −99,45 $ | 0,67 | 0,30 % | −2,01 |
| `A2_1H_DEFAULT` | 50 | 5 000 $ | 813 $ (8,1 %) | −107,66 $ | 0,65 | 0,32 % | −2,12 |
| `A2_1H_NO_BRK` | 6 → 50 | 2 500 → 5 000 $ | 428 → 572 $ | −28,40 → −49,28 $ | 0,61 → 0,55 | 0,08 → 0,14 % | −2,18 → −2,78 |

**Conclusion Step 3 :** augmenter le budget de risque sans edge OOS positif détruit proportionnellement du capital ; **aucune augmentation de `riskBudgetEquityRatio` n’est validée**.

---

## 5. Bras B — `target-exposure` (P7 daily, `costAwareRebalance: true`)

| Scénario & Fenêtre | Capital | PnL net | Rendement | CAGR | Expo. moy. | Max DD | Sharpe 365 | B&H même fenêtre |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `B1_P7_BTC_ETH_HL` · `5,58 ans` (`2021-05 → 2026-12`) | 20 000 $ | **+20 213,89 $** | **+101,07 %** | **+13,33 %** | 43,3 % | **28,34 %** | **0,55** (`n=2037`) | −26,52 % · DD 76,83 % · sh365 `0,21` |
| `B2_P7_4PAIRS_HL` · `5,58 ans` (`2021-05 → 2026-12`) | 40 000 $ | **+50 851,16 $** | **+127,13 %** | **+15,83 %** | 35,4 % | **32,53 %** | **0,64** (`n=2037`) | −20,97 % · DD 87,24 % · sh365 `0,31` |
| `B2_P7_4PAIRS_CONS` (`62 bps`) · `5,58 ans` | 40 000 $ | +31 618,95 $ | +79,05 % | +11,00 % | 35,4 % | 37,46 % | 0,50 (`n=2037`) | −21,39 % · DD 87,24 % · sh365 `0,31` |
| `B2_P7_4PAIRS_HL` · `200 j` (`MATCH_1H_FULL`) | 40 000 $ | −2 038,05 $ | −5,10 % | −9,10 % | 34,7 % | 23,06 % | −0,22 (`n=200`) | −36,12 % · DD 51,83 % |
| `B2_P7_4PAIRS_HL` · `80 j` (`MATCH_1H_OOS`) | 40 000 $ | −9 064,01 $ | −22,66 % | −69,04 % | 49,8 % | 23,06 % | −4,07 (`n=80`) | −50,28 % · DD 51,58 % |
| `B2_P7_4PAIRS_HL` · `17 j` (`MATCH_5M_FULL`) | 40 000 $ | **0,00 $** | **0,00 %** | 0,00 % | **0,0 %** | **0,00 %** | `ZERO_VARIANCE` | −21,03 % · DD 22,94 % |

- Sur le cycle complet Hyperliquid (`2021-05 → 2026-12`), alors que le Buy-and-Hold équipondéré termine négatif (`-21 %` à `-26,5 %`) avec `77–87 %` de drawdown, **P7 fait plus que doubler le capital (`+101 %` sur BTC/ETH, `+127 %` sur 4 paires) avec un drawdown contenu à `28–33 %`** et `1 763 $` de frais totaux sur 5,6 ans (`647` ordres).
- Dans la phase récente (`28 nov. → 15 déc.`), P7 reste entièrement en cash (`0 %` d’exposition) et évite la chute de `−21 %`. En revanche, lors du retournement d’automne (`26 sept. → 15 déc.`), l’exposition transitoire de `50 %` au-dessus de la SMA200 génère `−22,7 %` avant coupure vers le cash — ce qui correspond au profil attendu d’une stratégie tendancielle long-only.

---

## 6. Recommandations concrètes pour la suite

1. **Ne pas toucher à `riskBudgetEquityRatio` ni basculer en `15m`/`1h` avec les règles `paperSignalPolicy` actuelles** : ces règles sont calibrées pour le `5m` et sous-performent sur `15m` et `1h`.
2. **Pour « faire décoller » un budget de `40 000 $` proprement, privilégier le socle `target-exposure` (P7) en `paper` (ou un mix Core-Satellite) :**
   - P7 est déjà implémenté dans le runtime (`apps/agent/src/interpreter.ts`) et validé sur 5,6 ans de données Hyperliquid (`+127 %`, DD `32,5 %`, ~`35–43 %` du capital réellement investi).
   - Remarque importante : la mise en observation P7 est déjà prévue avec une exigence d’exécution sur vrai carnet dans [models/p7-prospective-campaign.md](../../models/p7-prospective-campaign.md), ou peut être lancée séparément sur un second agent `paper` `ONE_DAY` si l’opérateur veut comparer `5m` tactique vs `P7` daily en temps réel.
3. **Si l’on veut améliorer la poche intraday avant de lever son double verrou de taille (`riskBudgetEquityRatio` + `targetSignalNotional × confidence`) :**
   - Traiter d’abord la **calibration de confiance** (`breakout`/`ema-cross` plafonnés vers `0,10–0,20`) et repenser des **protections adaptées au timeframe** (trailing et `boxStretch` exprimés en multiples d’ATR plutôt qu’en bps fixes `5m`) dans un nouveau modèle dédié `Model → Review → Implement → Verify`, avant toute validation OOS.
4. **Côté production actuelle (`btc-usd--multi`) :** clôturer et déployer le lot P1 local (reprise SQLite idempotente, fraîcheur du leader BTC, correction `/portfolio`, fiabilisation historique dashboard) et décider séparément l’activation de `NEXT_PRIMARY_CLOSE` dans `tradingCycleMachine` selon [models/paper-passive-order.review.md](../../models/paper-passive-order.review.md).

---

## 7. Suivi A1 — Évaluation OOS du mode adaptatif ATR (`atrAdaptiveMode`)

Conformément aux modèles [models/paper-signal-policy.md](../../models/paper-signal-policy.md) (`INV-PSP10` à `INV-PSP13`, revue [models/paper-signal-policy.review.md](../../models/paper-signal-policy.review.md)), `atrAdaptiveMode` a été implémenté (recalibrage de confiance `[0,6 ; 1,0]`, seuils `boxStretch` et sortie anticipée en multiples d’ATR, trailing adaptatif ATR et exposition de `riskBudgetEquityRatio` en option stratégie) puis évalué hors-échantillon sur les mêmes jeux Hyperliquid (`evidence-paper-optimization-2026-12-15/atr-adaptive-summary.json`).

| Variante (`atrAdaptiveMode: true`) | Ratio SL | Fenêtre | PnL net | Clôtures | Win rate | PF | Max DD | Sharpe 365 | Entrée moy. | Porte OOS |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `ATR_5M_DEFAULT` | `6 bps` | `5m` récente | +24,31 $ | 192 | 55,7 % | 1,05 | 0,33 % | +1,00 | 957 $ | Non applicable |
| `ATR_5M_R30` | `30 bps` | `5m` récente | +192,35 $ | 192 | 55,7 % | 1,11 | 1,01 % | +2,26 | **3 162 $** | Non applicable |
| `ATR_15M_DEFAULT` | `6 bps` | IS / **OOS** | −179,69 $ / **−163,92 $** | 117 / **83** | 39,3 / **37,3 %** | 0,59 / **0,46** | 0,43 % | −9,82 | 799 / **619 $** | **Échec** |
| `ATR_15M_NO_BRK` | `6 bps` | IS / **OOS** | −80,45 $ / **−99,33 $** | 56 / **41** | 37,5 / **36,6 %** | 0,60 / **0,36** | 0,27 % | −8,67 | 814 / **618 $** | **Échec** |
| `ATR_15M_R30` | `30 bps` | IS / **OOS** | −729,97 $ / **−653,87 $** | 117 / **83** | 39,3 / **37,3 %** | 0,59 / **0,51** | 1,75 % | −8,35 | 3 063 / **2 570 $** | **Échec** |
| `ATR_1H_DEFAULT` | `6 bps` | IS / **OOS** | +55,50 $ / **−99,02 $** | 148 / **95** | 50,7 / **45,3 %** | 1,13 / **0,69** | 0,25 % | −3,07 | 566 / **464 $** | **Échec** |
| `ATR_1H_NO_BRK` | `6 bps` | IS / **OOS** | −110,63 $ / **−73,79 $** | 52 / **44** | 34,6 / **40,9 %** | 0,41 / **0,54** | 0,22 % | −3,50 | 582 / **457 $** | **Échec** |
| `ATR_1H_SPOT_NO_BRK` | `6 bps` | IS / **OOS** | −121,74 $ / **−93,57 $** | 16 / **11** | 50,0 / **54,5 %** | 0,54 / **0,53** | 0,49 % | −1,73 | **2 500 $** | **Échec** |
| `ATR_1H_R15` | `15 bps` | IS / **OOS** | +138,46 $ / **−250,50 $** | 148 / **95** | 50,7 / **45,3 %** | 1,13 / **0,68** | 0,63 % | −3,12 | 1 416 / **1 159 $** | **Échec** |
| `ATR_1H_R30` | `30 bps` | IS / **OOS** | +191,14 $ / **−484,64 $** | 148 / **95** | 50,7 / **45,3 %** | 1,10 / **0,67** | 1,22 % | −3,17 | 2 447 / **2 072 $** | **Échec** |
| `ATR_1H_R50` | `50 bps` | IS / **OOS** | +153,77 $ / **−760,11 $** | 148 / **95** | 50,7 / **45,3 %** | 1,06 / **0,65** | 1,91 % | −3,40 | 3 035 / **2 818 $** | **Échec** |
| `ATR_1H_NO_BRK_R30` | `30 bps` | IS / **OOS** | −539,52 $ / **−346,24 $** | 52 / **44** | 34,6 / **40,9 %** | 0,38 / **0,56** | 1,05 % | −3,36 | 2 489 / **2 150 $** | **Échec** |

**Enseignements A1 :**
1. **Verrou de dimensionnement levé sur le plan mécanique :** le notionnel moyen d’entrée grimpe jusqu’à **`3 162 $` (`ATR_5M_R30`)** et **`2 818 $` en OOS `1h` (`ATR_1H_R50`)**, contre `505–813 $` auparavant.
2. **Signal intraday insuffisant en tendance baissière OOS :** en `1h` IS (marché haussier `+29,06 %`), `ATR_1H_DEFAULT` / `R15` / `R30` / `R50` sont positifs (`PF = 1,06–1,13`), mais en OOS baissier (`−49,50 %`) toutes les variantes `15m` et `1h` restent sous `PF = 0,69` (`gate = false`). Même en `5m` récente, `ATR_5M_DEFAULT` fait moins bien que le baseline (`+24,31 $`, `PF = 1,05` vs `+66,55 $`, `PF = 1,24`).
3. **Décision de gating :** laisser `atrAdaptiveMode: false` (opt-in strict) sur `btc-usd--multi` et ne pas augmenter `riskBudgetEquityRatio`. Le déploiement de capital à fort rendement risque/rendement relève de la voie parallèle **P7 daily (`p7-daily--multi`)**.
