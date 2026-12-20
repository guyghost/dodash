# P1.9e — Préparation et consultation du pilote de janvier, 20 décembre 2026

**Hors ligne uniquement.** Le [modèle](../../models/paper-abc-dispatch.md) et la [revue](../../models/paper-abc-dispatch.review.md) étendent la [répétition de sept jours](paper-abc-experiment-2026-12-20.md). Pas de déclencheur installé, de déploiement ou de lecture du marché de janvier. Le transport injecté de la démonstration répond en mémoire. La commande ne prend ni clé ni adresse réseau.

## Depuis la racine du dépôt

Dépendances du workspace installées ; versions vérifiées : Node 22.23.3 (SQLite intégré, chargement TypeScript natif), SWI-Prolog 11.0.3 pour générer la semaine. Construire les dépendances si nécessaire, puis les modèles :

```sh
pnpm --filter @dodash/models build
node apps/agent/scripts/abc-experiment.mjs prepare
```

`prepare` rend du JSON et **sort avec le code 2 attendu**. Ce diagnostic est volontairement fermé : il ne reçoit ni ne certifie de preuves. L’empreinte `b4add35d15935ea7546983c4b129b4143a0fedd746ccac1253798448cccf4ca3` décrit le manifeste de janvier, pas un binaire. Les six exigences non attestées sont le manifeste exécutable, la parité numérique exacte V1 du moteur cible, la veille indépendante, le STOP durable, le budget de 2 016 lots et l’autorisation humaine. Après le 23 janvier à 00:00 UTC, la préparation est expirée. Aucun décalage automatique.

Pour conserver une **simulation** et consulter ses résultats séparément :

```sh
D=$(mktemp -d)
DB="$D/semaine.sqlite"
node apps/agent/scripts/abc-experiment.mjs simulate "$DB"
node apps/agent/scripts/abc-experiment.mjs report "$DB" 1
node apps/agent/scripts/abc-experiment.mjs report "$DB" 7
```

Le raccourci `pnpm --filter @dodash/agent abc:experiment report "$DB" 7` accepte le même chemin absolu. Le fichier, privé et non versionné, n’est publié sur disque à l’emplacement demandé qu’après la dernière transaction. Le répertoire doit exister et permettre les liens physiques. Toute destination existante est refusée. Ne pas utiliser une base de campagne. Les jours admis vont de 1 à 7. Le lecteur ouvre le fichier existant en lecture seule ; code 0 pour `REPORT_READY`, 2 pour `INCOMPLETE`, 1 en cas de refus ou d’erreur. Les sorties sont étiquetées `LOCAL_SIMULATION`.

Les champs `arms.A/B/C` distinguent la variation quotidienne (`dailyNet`), le net cumulé (`cumulativeNet`), le capital marqué, le réalisé et le latent, les frais déjà déduits, le drawdown maximal, les trades clos et gagnants, les positions et les ordres en attente. Le taux de réussite est nul (`null`) avant la première clôture. Les écarts `B-A`, `C-B`, `C-A` sont en USD fictifs. **Le scénario est construit pour tester les raccords et le passage de minuit, pas pour classer les stratégies.**

## Vérification

- **V1** — [Échéances et préparation](../../models/paper-abc-dispatch.test.ts) : 2 016 réveils à partir du curseur, du 23 janvier 2027 à 00:06 au 30 à 00:01 UTC. 8 064 POST simulés, 16 924 lignes avec les raccords, 24 192 décisions. Volumes nominaux hors panne, pas une estimation de coût.
- **V2** — [Transport](../../apps/agent/scripts/abc-candles.test.mjs) et [observation ponctuelle](../../apps/agent/scripts/abc-pilot-public.test.mjs) : quatre POST séquentiels bornés, 30 s partagées, 256 Kio par réponse, annulation, aucune relance implicite. Le lecteur ponctuel reste indépendant de janvier.
- **V3** — [Cycle SQLite](../../apps/agent/test/abc-experiment/runtime.test.ts) et [semaine](../../apps/agent/test/abc-experiment/week.test.ts) : veto STOP pendant la lecture ou le calcul, réponse tardive ignorée, reprise, retard critique, horloge revérifiée avant transaction. La simulation longue utilise les indicateurs SWI et ne constitue pas une attestation de Tau sur la cible.
- **V4** — [Commandes opérateur](../../apps/agent/scripts/abc-experiment.test.mjs) : réseau interdit dans le processus de test, refus de fichier absent, étranger ou existant selon la commande, contrôle des projections J1 et J7. Lors de l’essai manuel, les sept rapports ont été relus, de 288 à 2 016 lots. Empreinte SHA-256 du fichier inchangée avant et après les sept lectures ; taille observée 27 815 936 octets, non contractuelle.

```sh
pnpm --filter @dodash/models test paper-abc-dispatch paper-abc-experiment
pnpm --filter @dodash/agent test:abc-experiment
pnpm --filter @dodash/agent test:abc-pilot
pnpm --filter @dodash/agent test:abc-activation
pnpm --filter @dodash/agent test:abc-watch
```

L’étape suivante de mise en service devra définir l’artefact privé, le stockage et le déclencheur réels, la politique de nouvelles tentatives et leur budget, puis vérifier les six contrôles. Aucune de ces décisions n’est déduite de ce test.
