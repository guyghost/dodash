# Surveillance locale du paper trading A/B/C — 20 décembre 2026

[Spécification](../../models/paper-abc-watch.md) · [Superviseur](../../models/paper-abc-watch.machine.ts) · [Lecture et journal](../../apps/agent/scripts/abc-watch-storage.mjs) · [Minuterie indépendante](../../apps/agent/scripts/abc-watch-runtime.mjs)

Depuis la racine, dépendances compilées, Node 22.23.3 et SWI-Prolog :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-abc-watch
pnpm --filter @dodash/agent test:abc-watch
```

La commande lance une simulation finie, pas un service en arrière-plan. Aucun réseau, ordre externe ou changement de campagne. Les observations procèdent de transactions du moteur économique sur données synthétiques, pas du JSON du dashboard.

- V1 — `paper-abc-watch.test.ts` et `paper-abc-watch.machine.test.ts` : identité, refus du mode réel, aucune lecture sans configuration, seuils exacts sur la clôture attendue et fin au lot 8 064.
- V2 — `abc-watch.integration.test.ts` : trois transactions, 36 décisions, 20 opérations. A ouvre une position courte ETH, B et C la filtrent ; SOL est commun aux trois. Un réveil manqué déclenche `LATE`, conservé après redémarrage, sans doublon. La troisième transaction commune entraîne `RESOLVED`. Lecture sous `query_only`, compteur de mutations inchangé.
- V2/V3 — `abc-endurance/run.test.ts` : 144 lots et 1 728 décisions avec indicateurs SWI. Lecture après chaque commit, y compris après la reprise 48 et le rapprochement 96. Aucune fausse alerte ; un `STOPPED` final. Ce STOP de test n’est pas la fin naturelle d’une campagne.
- V3 — `abc-watch-storage.test.mjs`, `abc-watch-runtime.test.mjs` et tests de machine : interruption à 10 s, concurrence, journal corrompu, retour arrière transactionnel, rotation à 100 événements par run, lecture du fichier inchangé, horloge minute et panne d’écriture.

## Utilisation privée dans un processus local de test

`startPaperAbcWatch({ expectedRun, paperPath, alerts, now })` reçoit l’identité approuvée du pilote synthétique (`runId`, `version`, `mode`, `approved`, `private`), le chemin SQLite du pilote, une connexion `DatabaseSync` **distincte** réservée aux alertes et une fonction retournant le temps UTC de simulation en ms. Sans configuration : `DISABLED`. Fournir un fichier privé pour `alerts` si la reprise après redémarrage est nécessaire. Une connexion mémoire ne survit pas à la fermeture.

Première observation immédiate puis une par minute. `snapshot()` donne le dernier état, `events()` les changements d’incident. À +5 min : avertissement ; à +15 min : critique. Vérifier le curseur et les trois révisions avant intervention, jamais de relance automatique. `stop()` coupe seulement la minuterie, puis le propriétaire ferme sa connexion aux alertes. Le superviseur ne peut ni arrêter ni réarmer le moteur. `WRITE_FAILED` exige une intervention : vérifier le stockage avant de réinitialiser le superviseur. Pas de notification externe ni de surveillance de la panne du superviseur lui-même.

Le [raccordement au flux public](../../models/paper-abc-pilot.md) reste séparé. Aucun processus persistant ni campagne continue n’est activé par cette livraison.
