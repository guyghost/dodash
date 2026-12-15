# DoDash · Audit du paper trading du 13 décembre 2026

**L’agent traite les quatre paires à la cadence prévue. Le portefeuille perd 359,83 USD depuis sa remise à zéro et la simulation confirme des ordres que le rejeu refuserait.** Je garderais la campagne en observation. Je corrigerais d’abord les règles d’exécution et de reprise, avant toute optimisation de stratégie.

Agent `btc-usd--multi` sur [le dashboard paper](https://dodash-paper-dashboard.guyghost.workers.dev/). Montants en USD simulés et heures de Paris, sauf mention contraire. Arrêté au 13 décembre à 13 h 05. Analyse en lecture seule, aucun ordre, redémarrage ou changement de configuration.

## 1. Résultats réconciliés

| Périmètre | Depuis la remise à zéro du 18 nov. à 11 h 29 | Depuis le déploiement du 10 déc. à 16 h 50 |
| --- | ---: | ---: |
| Capital initial de la période | 40 000,00 | 39 670,18 |
| Capital final | 39 640,17 | 39 640,17 |
| Résultat net | −359,83 (−0,90 %) | −30,01 (−0,076 %) |
| Exécutions confirmées | 2 725 | 56 |
| Positions clôturées | 1 348 | 28 |
| Gagnantes | 676 (50,1 %) | 9 (32,1 %) |
| Gain moyen / perte moyenne | +2,45 / −3,00 | +3,35 / −3,17 |
| Gain net par position | −0,27 | −1,07 |
| Profit factor | 0,82 | 0,50 |
| Frais inclus | 279,09 | 9,96 |

Le total depuis novembre mélange plusieurs versions. Les deux premiers jours UTC représentent à eux seuls 242,43 USD de perte, soit 67 % de la perte cumulée. Sur l’ensemble, la suppression comptable des frais laisserait encore −80,74 USD, glissement inclus. Sur la version actuelle, les 28 positions donnent −17,55 USD aux cours de décision, puis −2,49 USD de glissement simulé et −9,96 USD de commissions. Les calculs utilisent les valeurs non arrondies.

| Paire | Net depuis novembre | Net version actuelle | Gagnantes / clôturées sur cette version |
| --- | ---: | ---: | ---: |
| BTC | −238,81 | −20,30 | 3 / 12 |
| ETH | −118,74 | −12,66 | 2 / 8 |
| SOL | −39,52 | +1,40 | 2 / 4 |
| XRP | +37,24 | +1,55 | 2 / 4 |

Sur la dernière version, 16 longs perdent 16,07 USD et 12 shorts perdent 13,94 USD. Les 24 entrées `breakout` perdent 21,88 USD, les 4 entrées `ema-cross` perdent 8,13 USD. Les 19 sorties au marché concentrent −45,55 USD contre +15,54 USD sur les 9 sorties limites. Le type de sortie dépend de la trajectoire du prix. Retirer les stops sur ce constat fausserait l’analyse. Le 11 décembre UTC représente neuf clôtures perdantes sur neuf, pour −33,95 USD. Cette concentration et le faible effectif justifient une validation indépendante avant d’écarter une paire ou une stratégie.

La baisse maximale depuis le dernier sommet vaut **47,97 USD (0,121 %)** entre le 11 décembre à 7 h 20 et le 13 à 2 h 40. Calcul sur les 819 valorisations consolidées à cinq minutes, hors variations intrabougie. Exposition brute maximale observée à ces clôtures de 2 232,12 USD, avec une position ouverte sur 315 des 819 observations. L’exposition finale est nulle. Le résultat du jour, +8,50 USD, concorde avec les quatre positions clôturées depuis minuit UTC.

## 2. Connexions réellement observées

| Liaison | Résultat du contrôle |
| --- | --- |
| Dashboard → API → Agent → SQLite | Les trois lectures `state`, `cycles`, `pnl` alimentent l’interface. Le solde affiché concorde au centime avec le portefeuille persistant. |
| Route dédiée `/portfolio` | **Défaillante.** HTTP 200 dans les journaux du Worker et corps affiché `undefined` dans le navigateur. La même instance renvoie `portfolioSummary.ok = true` sous `/state`. |
| Planification → décisions | 819 clôtures consécutives par produit, de 16 h 55 le 10 à 13 h 05 le 13. 3 276 décisions admises, dont 3 220 sans action et 56 confirmations. Les quatre événements intermédiaires `RUNNING` sont exclus. |
| Agent → MCP → marché | 3 276 instantanés de décision Hyperliquid. Le 12 à 9 h 05, Hyperliquid et dYdX ont renvoyé `NETWORK_UNAVAILABLE` via MCP. Les quatre décisions ont été récupérées en 61 à 99,5 s sur la même clôture. Aucun basculement réussi vers dYdX observé. |
| Contrôle du prix Coinbase | 28 contrôles réussis sur 28 ouvertures. Écart maximal de 12,71 points de base pour une limite de 200. La réduction d’une position paper est exemptée. Ce contrôle ne garantit ni prix exécutable ni liquidité. |
| IA en observation | **Aucun nouveau signal** depuis le 19 novembre. 6 552 événements `ai_trend_unavailable` sur cette version, dont 3 276 erreurs v1 `AI_PROVIDER_ERROR` et 3 276 échecs v2 sans motif précis. Ce total compte les résultats de collecte, pas les requêtes facturées. |
| Isolation | Les quatre Workers ciblent bien les services paper, avec KV, Durable Object et Analytics Engine distincts. Trading live et perp désactivés. Zéro ordre perp enregistré sur cette instance. Aucun appel de trading réel testé. |

Les 3 280 événements de cycle portent la version Cloudflare `9ab41837-9920-41ab-8390-26c9c263b80c`. Les logs de démarrage donnent `buildSha=unknown`. La revue vise le commit local [3dddbee](https://github.com/guyghost/dodash/commit/3dddbee862bb32359280780b35ee996e9c43e435). La correspondance exacte du code déployé avec ce commit reste à établir.

## 3. Revue du code par priorité

### P1 · Aligner les exécutions et les protections

[trading-effects.ts L203](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-effects.ts#L203), [interpreter.ts L453](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/interpreter.ts#L453), [index.ts L61](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/paper-execution/src/index.ts#L61), [replay.ts L638](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/replay.ts#L638). Le carnet réel est réservé au perp. En paper, les 37 limites sont exécutées immédiatement au prix de clôture avec un coût maker de 1 point de base. Avec la politique paper activée, le rejeu vérifie la bougie suivante. Le modèle du dépôt rejette trois confirmations observées.

| Heure de Paris | Ordre confirmé | Limite | Extrême de la bougie suivante |
| --- | --- | ---: | ---: |
| 12 déc. 19 h 15 | Vente XRP | 0,78205 | Haut 0,78204 |
| 12 déc. 22 h 05 | Achat XRP | 0,78043 | Bas 0,78062 |
| 13 déc. 8 h 35 | Achat SOL | 58,174 | Bas 58,179 |

Ces trois écarts concernent deux positions. Pour les 34 autres limites, toucher le niveau ne prouve pas l’exécution dans le carnet. Soustraire trois lignes ne donnerait pas un PnL corrigé, puisque les décisions suivantes dépendent de la position.

[paper-signal-policy.ts L265](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/models/paper-signal-policy.ts#L265), [interpreter.ts L848](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/interpreter.ts#L848), [replay.ts L668](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/replay.ts#L668). Le 11 à 12 h 20, achat BTC à 47 115, stop initial 46 884,11. La bougie descend à 46 866 puis clôture à 46 892. À stop fixé, la fonction pure produit `PAPER_STOP_LOSS` avec l’heure de déclenchement du runtime et `FILTER_SIGNALS` avec l’heure de fin de bougie du rejeu. C’est un test isolé de la règle, le journal ne conserve pas le motif final de toutes les sorties.

**Correction proposée.** Définir dans `models/` la durée de validité, les événements d’ordre en attente, de remplissage et d’expiration, l’horloge d’entrée, les gaps et la priorité du stop. Faire consommer la même politique par les deux chemins. Journaliser le motif final, la référence du prix, le spread et l’heure effective.

### P1 · Garantir une reprise sans double exécution

[paper-order-store.ts L108](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/paper-order-store.ts#L108), [interpreter.ts L1097](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/interpreter.ts#L1097), [trading-agent.ts L2155](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-agent.ts#L2155). En test local, une lecture SQL en erreur permet de recalculer une exécution déjà confirmée. Une mise à jour touchant zéro ligne peut également retourner `CONFIRMED`. Une interruption après confirmation, avant sauvegarde du portefeuille, peut laisser la machine en `persisting` avec l’ancien solde. Bloquer la soumission sur erreur de lecture, exiger une transition SQL conditionnelle avec `RETURNING`, et enregistrer le portefeuille avec l’exécution ou le reconstruire de manière idempotente.

Aucune rupture de cash ou de quantité détectée sur les 2 725 exécutions conservées depuis le reset. Un cas XRP du 21 novembre subsiste en `INTENT_PERSISTED` alors que son cycle est rejeté pour `EXECUTION_QUOTE_UNAVAILABLE`. Le journal n’indique aucune exécution associée. Synchroniser les statuts terminaux.

### P1 · Contrôler l’âge des indicateurs BTC

[trading-agent.ts L2100](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-agent.ts#L2100), [replay.ts L981](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/replay.ts#L981). L’agent vérifie la granularité du leader et réutilise ses derniers indicateurs. Après une erreur BTC, un ancien signal peut provoquer une sortie d’altcoin. Le rejeu cherche la bougie exacte. Exiger la même identité de bougie de décision et définir le cas « leader indisponible » sans désactiver les protections locales. Les 56 confirmations ont un `candleClosedAt` d’indicateur égal au début de la bougie, soit 300 s avant la date de clôture de la valorisation. Normaliser les deux conventions avant comparaison.

### P1 · Fiabiliser l’API et les chiffres affichés

[worker.ts L110](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/worker.ts#L110) utilise le résultat de `getPortfolioSummary()` sans attendre l’appel RPC. Le double de test synchrone masque l’erreur. Le test local asynchrone renvoie un 500 et un objet vide. Sur Cloudflare, le statut observé est 200 avec un corps inutilisable. Ajouter `await`, typer le stub RPC et tester le contenu contre `state.portfolioSummary`.

[trading-agent.ts L1131](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-agent.ts#L1131), [App.tsx L940](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/dashboard/src/App.tsx#L940). Le dashboard affiche −2,78 USD de réalisé et 4,62 USD de frais. On retrouve ces deux valeurs en prenant uniquement les 25 dernières confirmations parmi les 50 points. Le graphe initialise en outre certaines paires avec une valeur future ou actuelle. Séparer journal paginé, agrégats de campagne et série de valorisation par clôture. À défaut de donnée, afficher un trou. Distinguer un rafraîchissement HTTP récent d’une décision récente par paire.

### P2 · Isoler et diagnostiquer l’IA

[trading-agent.ts L2493](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-agent.ts#L2493), [ai-decision-gateway.ts L100](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/ai-decision-gateway.ts#L100), [ai-trend-producer.ts L528](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/ai-trend-producer.ts#L528). La requête au fournisseur part directement de l’agent de trading. La collecte quotidienne est relancée à chaque cycle de cinq minutes. La déduplication SQL arrive après l’appel. Les erreurs v1 regroupent plusieurs causes, dont échec réseau et réponse HTTP non valide. La cause exacte reste inconnue. Déplacer les appels dans un AI Worker dédié, dédupliquer avant appel par produit, clôture, horizon et version, limiter les réessais et journaliser statut HTTP et classe d’erreur sans secret. Conserver le mode observation et les décisions dans les modèles.

### P2 · Déploiement et observabilité

[ci.yml L105](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/.github/workflows/ci.yml#L105), [trading-agent.ts L2484](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/apps/agent/src/trading-agent.ts#L2484). La CI déploie la cible par défaut et vérifie notamment un refus 401. Ajouter un contrôle paper qui valide le SHA du Durable Object, le schéma des quatre réponses en lecture, la cadence et le rapprochement du portefeuille. Émettre séparément les tentatives et les résultats terminaux. Une notification doit distinguer une source de secours indisponible, une bougie perdue et une collecte IA en échec.

## 4. Prochaine campagne de backtesting

Le CLI par défaut utilise Coinbase, le spot long seul, une décision maximale de 2 000 USD et des seuils de 150/300 points de base. Le rejeu multi-produit partage une trésorerie et applique les contraintes spot. Le paper utilise Hyperliquid, des longs et shorts simulés, quatre soldes de 10 000 USD au reset, une décision maximale de 2 500 USD et des seuils configurés de 50/150 points avec ATR et plafond spécifique à cinq minutes. Voir [cli.ts L65](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/cli.ts#L65), [suite.ts L288](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/suite.ts#L288), [multi-product-replay.ts L215](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/multi-product-replay.ts#L215). Le rejeu par produit possède déjà une politique optionnelle exploitable.

1. **Model et Review.** Fixer les hypothèses dans les modèles et valider les cas de limite non touchée, stop sur la bougie d’entrée, leader en retard et reprise interrompue. Geler la configuration et la version par campagne.
2. **Implement et Verify.** Rejouer un flux commun sur les quatre paires. Même fenêtre glissante de 200 bougies pour indicateurs et stratégies, ordre BTC en premier, mêmes soldes d’ouverture, mêmes coûts et mêmes contrôles de risque. Comparer les signaux, refus, ordres, expirations, positions, cash et valorisations à chaque étape. Expliquer tout écart avant d’optimiser. Corriger aussi le short terminal ignoré et le facteur d’annualisation fixe dans [metrics.ts L55](https://github.com/guyghost/dodash/blob/3dddbee862bb32359280780b35ee996e9c43e435/packages/backtest/src/metrics.ts#L55).
3. **Évaluation indépendante.** Séparer chronologiquement réglage et validation. Comparer la version figée à des variantes sans EMA puis sans breakout, sur plusieurs régimes, en faisant varier frais, spread, glissement et délai. Conserver les protections. Rapporter espérance nette, profit factor, drawdown, exposition, rotation et taux d’exécution. Garder la dernière période hors réglage.

## 5. Preuves et limites

Les fichiers du dossier `evidence-paper-2026-12-13` accompagnent cette revue. `session.json` rassemble la configuration et les agrégats. `fills.json` contient les 56 exécutions, leurs bougies de décision et la bougie suivante des 37 limites. `equity.csv` contient les 819 valorisations. Les dates numériques sont en millisecondes Unix.

Calcul depuis le reset par produit, de position nulle à position nulle, en cumulant les variations de trésorerie et en vérifiant prix × quantité signée moins frais. Aucun retournement direct détecté. Cette méthode inclut les anciennes clôtures dont le champ `realizedPnl` manque. Les journaux Workers non échantillonnés ont été vérifiés par tranches temporelles avec quatre produits distincts par clôture et sans doublon. Analytics Engine, échantillonné, a servi au recoupement.

À la racine du dépôt avec les dépendances installées, le contrôle local s’exécute sans accès aux marchés.

```sh
pnpm --filter @dodash/models --filter @dodash/paper-execution... build
node docs/analysis/evidence-paper-2026-12-13/verify.mjs
```

Le contrôle retrouve à l’identique les exécutions et soldes à partir des ordres déjà décidés. Il ne régénère pas les signaux. La purge des cycles sans action empêche de reconstituer chaque fenêtre d’entrée à partir de SQLite seul. Archiver à l’avenir les bougies, cotations, états initiaux et décisions par campagne. Aucun nouveau backtest de performance lancé.

Contrôles locaux sur Node 22 et pnpm 11.23. Typage et lint réussis. 1 645 tests Vitest réussis sur 12 paquets après relance de l’agent et du backtest à trois processus pour lever trois dépassements de délai. Les 18 tests d’intégration P7 restent non vérifiés, car l’environnement bloque l’écoute sur `127.0.0.1` avec `EPERM`.
