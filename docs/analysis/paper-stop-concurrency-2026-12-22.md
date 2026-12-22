# P2.0y — Surveillance des stops pendant le calcul de C

**PASS local : 40 lectures de carnet simulées, aucune manquée, retard médian 2,677 ms et maximal 8,428 ms.** Le [banc](../../apps/agent/scripts/paper-stop-concurrency.mjs) a fonctionné 105,007 s sur horloge monotone réelle (Node 22.23.3). Le retard mesure le départ de la lecture par rapport à la grille, sans transport réseau. Le seuil admissible est de 500 ms inclus. [Trace JSON](evidence-paper-stop-concurrency-2026-12-22.json) · [Modèle](../../models/paper-stop-concurrency.md).

## Les réveils ont-ils eu lieu pendant les calculs ?

Le thread principal utilise deux [relais](../../models/paper-stop-continuity.md), un par position fictive. Dans le [thread séparé](../../apps/agent/scripts/paper-stop-concurrency-worker.mjs), trois attentes synchrones successives bloquent la boucle du moteur, puis C calcule douze cycles sur la fixture de quatre actifs. Aucun blocage artificiel ne se superpose au calcul. L’intersection est vérifiée avec les **départs effectifs** des lectures, sur les intervalles début inclus, fin exclue.

| Phase | Durée mesurée | Créneaux concernés (s) | Lectures SOL + ETH |
|---|---:|---|---:|
| Blocage 5 s | 5,001 s | 5 | 2 |
| Blocage 10 s | 10,005 s | 10 et 15 | 4 |
| Blocage 30 s | 30,009 s | 20 à 45 par pas de 5 | 12 |
| Calcul C | 18,672 s | 50, 55 et 60 | 6 |

Les 24 lectures de ce tableau ne couvrent que les quatre phases ; 16 ont eu lieu en dehors. Le moteur a confirmé la position SOL protégée attendue au dernier pas. Cette charge de calcul est indépendante des deux positions de test, sans transfert d’ordre ni de décision financière.

## Relais et arrêt

Les 18 créneaux de 0 à 85 s par actif ont été servis. Le créneau à 90 s était également dû avant la publication effective à 90,002125 s : il a donc été servi sous l’ancien stop, soit **38 lectures avant remplacement**. Les créneaux communs sont partagés entre cadences. Sur chaque produit, 19 observations à 5 s et 7 à 15 s avant remplacement.

À la publication, révocation ETH sans lecture supplémentaire. Sur SOL uniquement, passage du stop de 99 à 101 au-dessus du bid synthétique constant de 100 : contact au créneau de 95 s à cadence rapide et de 105 s à cadence lente. Deux lectures supplémentaires, puis arrêt des relais et fermeture du Worker. Cet écart de 10 s est construit par la grille et ne représente pas un gain.

## Vérification et reproduction

- V1 — [Tests du verdict](../../models/paper-stop-concurrency.test.ts) : échéances, chevauchements, ordonnancement, compteurs, erreur moteur et bilan incomplet. Relecture de la trace par le modèle recompilé à verdict identique.
- V2 — [Tests de la boucle](../../apps/agent/scripts/paper-stop-concurrency.test.mjs) : retard de 501 ms, pas de rattrapage, remplacement et révocation, arrêt avant lancement, erreur, Worker bloqué et échéance. [Tests du relais](../../apps/agent/scripts/paper-stop-continuity.test.mjs) inchangés.
- V3 — Sur la trace, second calcul indépendant des retards, recouvrements, unicité des créneaux et compteurs des deux cadences. Les durées varient entre exécutions.

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-stop-concurrency paper-stop-continuity
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-concurrency.test.mjs scripts/paper-stop-continuity.test.mjs
node apps/agent/scripts/paper-stop-concurrency.mjs
```

**Limites.** `Atomics.wait` immobilise le thread mais ne sature pas le processeur. L’essai n’évalue ni le réseau, ni le maintien sur sept jours, ni la rentabilité, ni une cible distante. Pas de modification de C, de campagne, d’ordre, de collecte publique ou de déploiement. Avant toute campagne, fixer une période indépendante, les plafonds de lecture, l’arrêt, la reprise et les critères de couverture. Ne pas utiliser ce diagnostic pour armer le pilote.
