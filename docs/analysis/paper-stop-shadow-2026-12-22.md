# P2.0v — Instantané C sur données publiques, 22 décembre 2026

**`FLAT` à la clôture de 09:45 UTC.** Aucune position exécutée encore ouverte dans le livre C reconstruit à cet instant. Cela ne dit rien sur les ordres en attente, les positions antérieures ou le portefeuille d’un autre agent. Aucune lecture L2, aucun contact mesurable, aucune comparaison financière. L’essai unique s’est arrêté sans relance.

[Rapport technique JSON](evidence-paper-stop-shadow-2026-12-22.json) · [Modèle](../../models/paper-stop-shadow.md) · [Revue](../../models/paper-stop-shadow.review.md) · [Source publique Hyperliquid](https://api.hyperliquid.xyz/info)

## Chronologie UTC

| Événement | Heure | Délai depuis le précédent |
|---|---|---:|
| Dernière clôture | 09:45:00,000 | — |
| Départ de la lecture | 09:46:04,319 | 64,319 s |
| Quatre réponses reçues | 09:46:06,333 | 2,014 s |
| Publication locale | 09:46:29,985 | 23,652 s |
| Fin du diagnostic | 09:46:29,994 | 0,009 s |

Préparation en 25,666 s sur 45 s autorisées ; publication 89,985 s après la clôture. Ce retard comprend l’attente choisie au départ et le calcul à froid de douze pas. Ce n’est ni une latence d’ordre, ni le temps d’un pas incrémental, ni une mesure de protection manquante sur une position réelle.

Quatre POST anonymes `candleSnapshot`, 212 bougies de cinq minutes par actif (BTC, ETH, SOL, XRP), soit 848 bougies. Première ouverture le 21 décembre à 16:05 UTC. Les 200 premières bougies par produit servent à l’échauffement. Les 12 décisions par produit de 08:50 à 09:45 UTC ont été reconstruites **après coup**, à partir d’un portefeuille initialement à plat, sans observation en direct pendant cette heure. Les dates recoupent la période breakout ; aucune lecture de l’archive réservée, comparaison de variantes, calibration ou évaluation de rendement. Aucun ordre, compte privé, déploiement ou processus persistant.

## Contrôles

- V1 — [Tests du modèle](../../models/paper-stop-shadow.test.ts) : bornes de départ et d’expiration, données manquantes, grilles, identités, protections LONG/SHORT et ordre non exécuté.
- V2 — [Moteur C](../../apps/agent/scripts/paper-stop-shadow-book.test.mjs) : sur données synthétiques, une réservation SOL au pas 11 devient position protégée au pas 12. [Transport et observation](../../apps/agent/scripts/paper-stop-shadow.test.mjs) : à plat, 48 lectures L2 maximales, contacts, partage des créneaux, trous, 429, régression d’horloge. Ces cas actifs ne sont pas des observations publiques.
- V3 — [Commande ponctuelle](../../apps/agent/scripts/paper-stop-shadow.mjs) exécutée une seule fois. Après la phase d’observation, contrôle en mémoire du SHA-256 des 12 clés canoniques des fenêtres de 201 bougies, recalculées directement depuis les colonnes des réponses, sans réseau. Les entrées ne sont pas archivées : le JSON permet de revérifier les délais et la cohérence du statut, pas de rejouer les prix. Ne pas relancer la commande publique pour reproduire le test.

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-stop-shadow
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-shadow.test.mjs scripts/paper-stop-shadow-book.test.mjs scripts/paper-stop-market.test.mjs scripts/abc-pilot-public.test.mjs
```

Suite recommandée : tester hors ligne le maintien du stop publié jusqu’à son remplacement ou sa révocation, mesurer le coût d’un pas incrémental, puis définir une période indépendante et un budget avant toute campagne. Ne pas choisir le moment de la prochaine lecture selon l’existence d’une position.
