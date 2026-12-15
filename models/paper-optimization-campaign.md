# Campagne comparative d’optimisation du paper trading (protocole figé)

Statut : **MODÉLISÉ ET APPROUVÉ POUR EXÉCUTION LOCALE EN LECTURE SEULE (2026-12-15)**.
Aucune configuration de production, stratégie active, permission ou déploiement
Cloudflare n’est modifié par cette étude.

## 1. Constat et question

Sur l’agent paper `btc-usd--multi` (`40 000 $` au total = `4 × 10 000 $` sur
`BTC-USD`, `ETH-USD`, `SOL-USD`, `XRP-USD`, horizon `FIVE_MINUTE`, commit `3dddbee`) :

1. **Capital sous-employé (`riskBudgetEquityRatio = 0.0006`)** : le risque par
   trade est borné à `6 bps` de l’équité (`~6 $` par SL sur `10 000 $`), soit
   un notionnel moyen d’entrée de `665 $` (`6,65 %` d’une poche, `1,66 %` du
   portefeuille total).
2. **Espérance nette négative en 5 minutes** : `-337,53 $` depuis la remise à
   zéro du 18 novembre (`-0,84 %`), et sur l’échantillon audité du 10–13 décembre
   `56` exécutions (`28` clôtures), profit factor `0,50`, `-17,8 bps/position`,
   avec `24/28` entrées issues de `breakout` et un plafond TP 5m à `105 bps`.

**Question :** en simulation réaliste (`NEXT_PRIMARY_CLOSE`), quel levier
améliore réellement l’espérance nette hors échantillon (OOS) sans gonfler le
drawdown — changer d’horizon (`15m`, `1h`) et/ou retirer `breakout` / le plafond
`105 bps`, basculer tout ou partie vers `target-exposure` (P7 daily), puis
seulement ajuster `riskBudgetEquityRatio` ?

## 2. Données et découpage chronologique (zéro fuite future)

Bougies OHLCV Hyperliquid publiques (`candleSnapshot`) pour `BTC-USD`, `ETH-USD`,
`SOL-USD`, `XRP-USD`, validées sans trou ni doublon (`validateCandleSeries`)
et archivées avec leur SHA-256 sous `docs/analysis/evidence-paper-optimization-2026-12-15/` :

1. **Fenêtre `5m` (`FIVE_MINUTE`, `300_000 ms`)** : série commune la plus longue
   disponible jusqu’au dernier close commun (`~17 jours`, `~4 992` bougies).
   Mesure descriptive sur la période récente (pas de split OOS distinct sur
   17 jours ; sert de contrôle de parité et de comparaison directe avec le live).
2. **Fenêtre `15m` (`FIFTEEN_MINUTE`, `900_000 ms`)** : série commune la plus
   longue (`~52 jours`, `~4 996` bougies). Après warmup indicateurs (`200`
   bougies), découpage strict :
   - **IS (`15m`)** : `60 %` premiers index après warmup ;
   - **OOS (`15m`)** : `40 %` derniers index (`~20 jours`), en rejeu continu ou
     segmenté avec warmup `200` bougies antérieures sans jamais évaluer d’ordre
     IS dans les métriques OOS (réinitialisation du portefeuille à `10 000 $` au
     début de l’OOS tout en conservant `200` bougies précédentes pour l’échauffement
     des indicateurs).
3. **Fenêtre `1h` (`ONE_HOUR`, `3_600_000 ms`)** : série commune la plus longue
   (`~208 jours`, `~4 999` bougies). Après warmup (`200` bougies) :
   - **IS (`1h`)** : `60 %` premiers index (`~120 jours`) ;
   - **OOS (`1h`)** : `40 %` derniers index (`~80 jours`, incluant tout l’automne
     et la session paper de novembre–décembre).
4. **Fenêtre `1d` (`ONE_DAY`, `86_400_000 ms`)** : historique Hyperliquid commun
   (`2020-09-21` → `2026-12-15` exclu, warmup `240` j → évaluation depuis
   `2021-05-19`), plus évaluation P7 exacte sur la sous-fenêtre `1h` complète
   (`~208 j`) et `1h OOS` (`~80 j`) en n’utilisant les bougies antérieures que
   comme warmup `240` j.

## 3. Bras figés avant le premier run

### Bras A — Politique paper tactique (`replayBacktest` + `NEXT_PRIMARY_CLOSE`)

Paramètres de référence identiques à `btc-usd--multi` :
- `initialCapital: 10_000` par produit (`40_000` agrégés sur les 4 paires),
- `targetSignalNotional: 4_000`, `confidenceCalibration: "POWER_QUARTER"` sur
  `ema-cross` et `breakout` (natif sur `rsi-reversion`),
- `strategyOptions: { positionAware: true, maxTrendStrength: 40, minRelativeVolume: 0.9 }`,
- indicateurs live (`emaFastPeriod: 9`, `emaSlowPeriod: 21`, `rsiPeriod: 14`,
  `atrPeriod: 14`, `rsiMode: "WILDER"`, `adxWarmupMultiplier: 2`, etc.),
- broker Hyperliquid : `feeBps: 6`, `makerFeeBps: 1`, `slippageBps: 2`,
- risque : `maxOrderNotional: 2_500`, `maxPositionNotional: 10_000`,
  `maxGrossExposure: 20_000`, `maxDailyLoss: 1_000`, `cooldownMs: 300_000`,
  `stopLossBps: 50`, `takeProfitBps: 150`, `atrStopLossMultiple: 1.8`,
  `atrTakeProfitMultiple: 3.5`,
- `paperSignalPolicy`: `enabled: true`, `executionStyle: "LIMIT_PASSIVE"`,
  `passiveExecution: "NEXT_PRIMARY_CLOSE"`, `candleLimit: 200`, et
  `leaderIndicatorsByStart` alimenté par `BTC-USD` sur exactement le même `start`.

Variantes figées :

| ID | Timeframe | Stratégies | `allowShort` | Cap TP 5m | Note |
| --- | --- | --- | --- | --- | --- |
| `A0_5M_LEGACY` | `5m` | `breakout, ema-cross, rsi-reversion` | `true` | `105 / 2.5×` | Contrôle sans `NEXT_PRIMARY_CLOSE` |
| `A0_5M_LIVE` | `5m` | `breakout, ema-cross, rsi-reversion` | `true` | `105 / 2.5×` | Référence réaliste du live |
| `A0_5M_NO_TP_CAP` | `5m` | `breakout, ema-cross, rsi-reversion` | `true` | désactivé | Isole l’effet du plafond `105 bps` |
| `A0_5M_NO_BRK` | `5m` | `ema-cross, rsi-reversion` | `true` | `105 / 2.5×` | Isole le retrait de `breakout` |
| `A1_15M_DEFAULT` | `15m` | `breakout, ema-cross, rsi-reversion` | `true` | n/a | Effet passage `5m → 15m` |
| `A1_15M_NO_BRK` | `15m` | `ema-cross, rsi-reversion` | `true` | n/a | `15m` sans `breakout` |
| `A2_1H_DEFAULT` | `1h` | `breakout, ema-cross, rsi-reversion` | `true` | n/a | Effet passage `5m → 1h` |
| `A2_1H_NO_BRK` | `1h` | `ema-cross, rsi-reversion` | `true` | n/a | `1h` sans `breakout` |
| `A2_1H_SPOT_NO_BRK` | `1h` | `ema-cross, rsi-reversion` | `false` | n/a | Ablation du short en `1h` |

### Bras B — Exposition cible P7 (`target-exposure`, `ONE_DAY`)

Rejeu exact du cœur `planTargetExposure` (`costAwareRebalance: true`) +
`targetExposureRiskGate` + `checkRisk` + `executePaperOrder` par créneau
indépendant de `10 000 $` :

| ID | Paires | Coûts | Fenêtres mesurées |
| --- | --- | --- | --- |
| `B1_P7_BTC_ETH_HL` | `BTC-USD, ETH-USD` (`20 000 $`) | `6 + 2 bps` | Complète (`2021-05 → 2026-12`), `1h full`, `1h OOS` |
| `B2_P7_4PAIRS_HL` | `BTC, ETH, SOL, XRP` (`40 000 $`) | `6 + 2 bps` | Complète (`2021-05 → 2026-12`), `1h full`, `1h OOS` |
| `B2_P7_4PAIRS_CONS` | `BTC, ETH, SOL, XRP` (`40 000 $`) | `60 + 2 bps` | Contrôle coûts conservateurs `62 bps` |

### Étape 3 — Sensibilité de dimensionnement (`riskBudgetEquityRatio`) sur OOS

Évaluée exclusivement sur la fenêtre **OOS** des horizons `15m` et `1h` (jamais
sur le jeu IS) avec `riskBudgetEquityRatio` ∈ `{0.0006, 0.0015, 0.0030, 0.0050}`
et `maxDecisionNotional = maxOrderNotional = 5_000` lorsque `ratio > 0.0006`
(`2 500` conservé pour `0.0006`).

## 4. Métriques et critères de décision figés

Pour chaque scénario et chaque fenêtre (agrégat équipondéré des 4 créneaux
`10 000 $` = `40 000 $`, ainsi que le détail par paire) :
- PnL net en USD et rendement total (`%`), PnL réalisé et latent, frais totaux,
- Profit Factor et win rate liquidatif (INV-26),
- Nombre de trades clôturés et taux d’expiration/annulation des limites passives,
- Drawdown maximal calculé sur la courbe consolidée horodatée,
- **Sharpe annualisé `CALENDAR_365`** calculé via `projectSharpe`
  ([backtest-annualization.md](backtest-annualization.md)), en publiant
  `observations` et la convention (INV-SA5), sans modifier `metrics.sharpe`
  (`LEGACY_252`),
- Benchmark Buy-and-Hold équipondéré (coûts d’entrée `6 + 2 bps`) sur exactement
  la même fenêtre.

**Porte de promotion OOS (Bras A) :**
Une variante intraday n’est retenue pour augmenter `riskBudgetEquityRatio` ou
envisager une activation paper que si, sur la fenêtre **OOS agrégée (4 paires)** :
1. `closedTrades >= 30`,
2. `pnl > 0` et `profitFactor > 1.15`,
3. `projectSharpe(..., CALENDAR_365)` positif (`> 0`),
4. `maxDrawdown <= 0.25`.

Si aucune variante intraday ne franchit cette porte OOS, le rapport recommande
explicitement de **ne pas relever `riskBudgetEquityRatio`** sur l’intraday,
consigne le meilleur compromis observé, et compare la trajectoire avec le Bras B
(`target-exposure`).

## 5. Invariants

1. Protocole commité / archivé dans `models/` et revu dans
   [paper-optimization-campaign.review.md](paper-optimization-campaign.review.md)
   avant l’exécution de la campagne.
2. Zéro fuite future : le leader `BTC-USD` utilise la même bougie `start`, les
   ordres `LIMIT_PASSIVE` utilisent `NEXT_PRIMARY_CLOSE`, et les fenêtres OOS ne
   sont jamais utilisées pour choisir les variantes.
3. Aucun fichier de production, secret, machine XState de trading ni configuration
   live n’est modifié.
4. Toutes les données collectées conservent leur provenance et empreinte SHA-256.
