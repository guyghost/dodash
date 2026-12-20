# P1.9 — Préparation hors ligne du pilote A/B/C, 20 décembre 2026

[Contrat](../../models/paper-abc-pilot.md) · [Revue](../../models/paper-abc-pilot.review.md) · [Surveillance](paper-abc-watch-2026-12-20.md)

**Préparation locale validée ; démarrage bloqué.** Aucune requête envoyée à Hyperliquid, aucun ordre réel, déploiement ou changement des collectes de janvier. Les réponses injectées sont simulées. Elles ne mesurent pas la performance prospective.

Le candidat `P1.9-v1` (`PUBLIC_CANDLES`, `TAU_200`, `POWER_QUARTER_V1_EXACT`) a pour empreinte SHA-256 `0177ac383a6db9d61f221d19b160416fb0a649e9ed234ce8db322be27c8d9bad`. La fenêtre proposée va du 2 février 2027 à 00:00 UTC au 2 mars exclu. A, B et C ont chacun 40 000 USD fictifs. Le journal synthétique refuse ce manifeste.

## Reproduire depuis la racine

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-abc-pilot paper-abc-continuous
pnpm --filter @dodash/agent test:abc-pilot
```

- **V1** — La machine refuse les identités incompatibles et l’armement. `pnpm --filter @dodash/agent prepare:abc` vérifie la référence V1, imprime le candidat et les quatre requêtes non envoyées, puis sort avec **2** (`blocked / MISSING_EVIDENCE`). Aucun justificatif n’est créé. Les six preuves requises sur la cible sont l’identité du manifeste et du code (`MANIFEST`), la parité exacte (`NUMERIC_PARITY`), la surveillance indépendante (`WATCH`), l’arrêt privé (`STOP`), le budget (`BUDGET`) et l’autorisation (`APPROVAL`). Même `ready` ne démarre rien.
- **V2** — Le décodeur contrôle BTC, ETH, SOL et XRP sur une grille de cinq minutes : 201 bougies initiales, puis deux dont le raccord. Les tests couvrent les absences, révisions, doublons, trous, erreurs d’ordre et clôtures futures. Voir aussi le diagnostic numérique ci-dessous.
- **V3** — Sept tests agent. Le calcul Tau sur quatre lots retrouve les preuves des 48 décisions et des livres sous Node 22. Les tests SQLite couvrent les positions distinctes, la restauration, les alertes dédupliquées, le retard, le STOP avant transaction, le refus du manifeste et l’échec de persistance d’un arrêt (`STORAGE_UNAVAILABLE`, aucune écriture économique). Le [coordinateur existant](../../models/paper-abc-continuous.machine.test.ts) vérifie la fin sans liquidation.

## Diagnostic numérique distinct du test Tau

Depuis Node 22.23.3 avec SWI-Prolog 11.0.3, passer le chemin du second exécutable Node 26.15.1 :

```sh
node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node
```

Sortie **1** observée : `NUMERIC_MISMATCH`. Sur les 144 lots synthétiques, 144 correspondent exactement à V1 sous Node 22, 140 sous Node 26. La confiance varie d’une unité de représentation sur BTC EMA et XRP breakout au lot 4, XRP breakout au lot 46, ETH breakout aux lots 63 et 110. Soit 15 différences sur 1 728 décisions, toutes `NO_ACTION`. Les 152 opérations, les 14 omissions et les livres sont identiques. Ce résultat ne garantit pas la parité du moteur cible. Aucun arrondi ni changement de la [référence V1](paper-abc-endurance-2026-12-20.md).

Étape suivante soumise à accord distinct : contrôler un échantillon de bougies publiques déjà clôturées en lecture seule, sans activer la campagne.
