# P1.9b — Deux observations publiques Hyperliquid, 20 décembre 2026

[Contrat du pilote](../../models/paper-abc-pilot.md) · [Préparation hors ligne](paper-abc-pilot-2026-12-20.md) · [API publique Hyperliquid](https://api.hyperliquid.xyz/info)

**Lecture ponctuelle, pas une campagne.** Deux évaluations indépendantes avec trois portefeuilles fictifs initialement vides à chaque fois, sans report de position. Les fenêtres de 201 bougies par actif se chevauchent. Les 200 premières servent à l’historique ; seule la dernière clôture est évaluée. Aucun changement d’horodatage ni écriture dans le journal synthétique, les agents ou les études prospectives.

| Clôture UTC | BTC | ETH | SOL | XRP | Décisions A/B/C |
|---|---:|---:|---:|---:|---|
| 01:10 | 47 008 | 1 565,2 | 60,259 | 0,79020 | 12 `NO_ACTION` |
| 01:15 | 47 031 | 1 566,2 | 60,285 | 0,79011 | 12 `NO_ACTION` |

À 01:10, seul le croisement EMA haussier sur SOL a produit un signal directionnel (`EMA_CROSS_UP`, confiance 0,106738). Aucun ordre proposé ni refusé. À 01:15, tous les signaux étaient `HOLD`. Zéro opération simulée. Aucun de ces deux points ne permet d’évaluer la rentabilité, le veto SHORT ou le suivi ATR.

Empreintes SHA-256 des séries OHLCV normalisées (pas des réponses HTTP brutes) :

- Lecture 01:15:58 UTC, capture publique réinjectée localement avec vérification des quatre corps de requête : `21f28fb87437670672a34fe6a13c740f9f374d54337d087186fd173e911eca10`.
- Lecture 01:18:14 UTC, exécution directe de la commande : `25bee18ddbc90f43f33bc7a3b2ba74e4287fd690f516d12833f19a8ca4f43805`.

## Nouvelle observation manuelle

Avec Node 22.23.3 et les dépendances du workspace compilées, depuis la racine :

```sh
node apps/agent/scripts/abc-pilot-public.mjs
```

Cette commande effectue une **nouvelle** lecture, pas un rejeu des deux observations. Quatre POST `candleSnapshot` vers `/info` uniquement, sans identifiants, sans redirection ni nouvelle tentative, délai réseau global de 30 s et plafond de 256 Kio par réponse. Clôture de cinq minutes commune datant d’au moins une minute. Le décodeur refuse les séries incomplètes ou incohérentes avant le calcul Tau et la simulation A/B/C. La sortie JSON n’est produite qu’après les douze décisions. Ni abonnement ni démarrage automatique.

Tests hors réseau : `pnpm --filter @dodash/models test paper-abc-pilot.market` (V2 : calendrier, validation des réponses et séparation du pilote) et `pnpm --filter @dodash/agent test:abc-pilot` (V2 : transport simulé et erreurs ; V3 : calcul Tau, synchronisation, surveillance et arrêts). Les contrôles V1 de préparation restent inchangés. La parité numérique du moteur cible et les autres autorisations de démarrage ne sont pas établies par la lecture publique.
