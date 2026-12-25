# P2.1s — Reprise de C sur bougies publiques et contrôle des carnets

Statut : normatif (2026-12-25), sous réserve de validation humaine. Diagnostic technique local, sans compte ni ordre réel.

## Constat

[P2.1i](../docs/analysis/paper-stop-collector-2026-12-23.md) a confirmé deux publications, à plat, sans lecture L2. [P2.1r](../docs/operations/paper-stop-rollover-2026-12-25.md) prouve la reprise de cas synthétiques prédéfinis uniquement. Vérifier maintenant la reprise ordinaire sur entrées de marché non prédéfinies et séparer la disponibilité des carnets d’une décision de stop. Le [holdout breakout](paper-breakout-holdout.md) reste aveugle : ni consultation de ses archives ni rendement intermédiaire, sélection ou calibration.

## Résolution pure et effets

`resolveStopMarketReplay(state,event) → StopMarketReplayState` et `paperStopMarketReplayMachine` XState v5. La coquille Node 22 lit le marché public si autorisé, calcule C, persiste en local et lance un second processus sans réseau. Aucun effet de trading. Les codes sont fermés.

1. `idle + START → collecting` : mode injecté sans réseau par défaut. Option explicite `--public-once` après autorisation séparée, une seule session le 25 ou 26 décembre 2026 UTC, première fenêtre disponible T+60..120 s d’une clôture UTC 5 min. Répertoire privé neuf et journal exclusif. Aucun appel si date, paramètres, horloge ou destination non valides. Une tentative consomme l’essai même en cas d’erreur.
2. `RESERVE → RESULT` : tracer avant chaque envoi le type, produit et créneau, une réponse au plus par réservation. Quatre requêtes `candleSnapshot` de [P2.0v](paper-stop-shadow.md) : BTC, ETH, SOL et XRP, 212 bougies closes par produit, 200 d’échauffement et douze pas. Décoder et valider toutes les fenêtres et connecteurs avant calcul ; interdiction des bougies en formation. `GRID_VERIFIED → computing`. Le moteur C inchangé produit le livre et les décisions complètes de 1 à 12. Sauvegarder à 11 un état privé lié aux entrées, à la configuration et au journal. Ne pas importer les soldes de P2.1r. `PUBLISHED → observing` uniquement sur publication cohérente au plus 45 s après départ. Seul le dernier état peut être observé, à partir de sa publication effective.
3. Au premier multiple de 5 s au moins 1 s après publication, quatre lectures `l2Book` **diagnostiques**, une par produit même à plat, contrôlent identité, date, niveaux et spread. Aucun prix d’exécution pour une poche à plat. Si une protection existe, partager cette lecture avec la surveillance de la position réelle du livre simulé ; jusqu’à onze autres créneaux de 5 s pour chaque position protégée encore sans contact, strictement avant T+300 s. Aucun appel supplémentaire pour une limite en attente, une poche à plat ou une position déjà touchée. Utiliser les gardes [P2.0s](paper-stop-market.md) : départ dans les 500 ms, réponse sous 2 s, fraîcheur et chronologie strictes, pas de rattrapage. Contact et profondeur sur quantité entière uniquement pour la position publiée ; profondeur insuffisante ne vaut jamais un prix. Une trame manquée est comptée, jamais remplacée. Pas de règlement de stop ni de liquidation forcée.
4. `OBSERVATION_ENDED → replaying` : comparer dans un processus neuf et sans réseau le dernier pas depuis 11 au calcul direct de 12, puis le rejeu C complet des douze pas depuis les mêmes entrées. Vérifier livre entier, décisions, opérations, protections, ordres, frais, soldes et risque par égalité exacte sous le même moteur de backtest ; ce n’est pas une validation indépendante de stratégie. `REPLAY_VERIFIED → ended` avec parité et couverture L2 distinctes (`COMPLETE` ou `PARTIAL`). `INVALID_SOURCE`, `INVALID_STEP`, `EXPIRED`, `INVALID_JOURNAL`, `MISMATCH` → `failed` ; `STOP`, `RATE_LIMIT`, réservation incertaine → `halted`. États stables, `RESET` hors session seulement. Aucun redémarrage de collecte après interruption.

## Invariants

1. Au plus 4 + 48 POST anonymes vers `https://api.hyperliquid.xyz/info`, sans redirection, secret, compte, transmission de portefeuille ni réessai. Délais bougies 30 s, 256 Kio par réponse. Annuler les appels restants sur arrêt ou 429. Aucun service permanent, calendrier, déploiement ou modification des pilotes existants.
2. Réservations durables et uniques avant effet. Rapport partageable limité aux horaires, empreintes, compteurs, couverture et verdicts techniques. Pas de corps HTTP, série de décisions, capital, gain ni comparaison de variantes dans le rapport. Interdire toute fuite de l’état privé dans les erreurs.
3. Une lecture technique à plat ne prouve ni déclenchement ni surveillance continue. Aucun remplacement du marché manquant par une donnée synthétique. Un contact n’autorise pas une vente. Le règlement à prix non prédéfini et la reprise après ce règlement nécessitent un protocole ultérieur.

## Vérification requise

- V1 — modèle, acteur, séquence, horloge, budgets, doublons, refus avant réseau et veto stables.
- V2 — simulation sans réseau : quatre carnets à plat, limite seule, protection et contact, profondeur insuffisante, carnet périmé, 429, arrêt, entrée altérée, réservation incertaine, contrôle de la reprise au pas 12 et du rejeu complet. Non-régression des lecteurs et témoins précédents.
- V3 — si autorisé, un essai public unique après les contrôles locaux. Vérifier indépendamment journal, horaires, appels et empreintes ; publier le bilan technique même en cas de refus, sans second essai. Suite globale et scan des secrets.
