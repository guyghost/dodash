# P1.9d — Répétition locale du pilote de sept jours, 20 décembre 2026

**Aucun démarrage sur marché.** La validation porte sur le [modèle](../../models/paper-abc-experiment.md) et sa [revue](../../models/paper-abc-experiment.review.md). Le seul identifiant accepté par le journal est `LOCAL-ABC-EXP-20270123-v1`. Les réponses au format Hyperliquid sont générées, pas téléchargées. La simulation ne mesure pas la rentabilité.

## Calendrier UTC figé

L’échauffement de 200 bougies commence le 22 janvier 2027 à 07:20. Les 2 016 bougies de décision commencent du 23 janvier 00:00 inclus au 30 janvier 00:00 exclu. Première clôture à 00:05, première lecture admissible à 00:06. Dernière clôture le 30 à 00:00. La grille ne recouvre ni le [breakout](../../models/paper-breakout-holdout.md), ni [P1.6](../../models/paper-abc-holdout.md), ni la [campagne de février](../../models/paper-abc-continuous.md), échauffements compris. La [collecte privée](paper-holdout-cloud-2026-12-19.md) reste indépendante.

## Reproduire hors ligne

Depuis la racine, dépendances installées, Node 22.23.3 avec `node:sqlite` et SWI-Prolog 11.0.3 sur le PATH lors de la vérification :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-abc-experiment paper-abc-watch paper-abc-continuous
pnpm --filter @dodash/agent test:abc-experiment
pnpm --filter @dodash/agent test:abc-activation
pnpm --filter @dodash/agent test:abc-pilot
pnpm --filter @dodash/agent test:abc-watch
```

La commande dédiée inclut le test long `ABC_EXPERIMENT_WEEK=1`, omis par défaut. Elle ne programme rien. Les bases temporaires sont supprimées à la fin ; les rapports ne sont pas publiés. Le [contrôleur](../../models/paper-abc-experiment.machine.ts) n’accepte pas d’événement d’armement réel. `PREPARE` puis `SIMULATE` avant le début créent les livres de test ; `RECOVER` relit une base existante sans l’initialiser. `RESET` ne supprime ni STOP ni marque d’utilisation.

## Résultats et portée

- **V1** — [Calendrier](../../models/paper-abc-experiment.calendar.test.ts) : demandes bornées aux quatre actifs, 201 bougies puis deux avec raccord. Refus des identités et calendriers étrangers. Aucun accès réseau dans le [test complet](../../apps/agent/test/abc-experiment/week.test.ts).
- **V2** — [Contrôleur](../../apps/agent/test/abc-experiment/runtime.test.ts) et [journal](../../apps/agent/test/abc-experiment/storage.test.ts) : reprise à froid après J1, perte d’accusé, STOP concurrent, temporisation, retard, bougie révisée. La semaine complète utilise les indicateurs glissants SWI, avec [comparaison exacte à Tau](../../apps/agent/test/abc-experiment/steps.test.ts) des deux premiers lots, pas des 2 016. Résultat : 24 192 décisions et 259 écritures d’opérations, pas 259 trades clôturés.
- **V3** — Trois livres de 40 000 USD fictifs. Les [rapports](../../apps/agent/test/abc-experiment/report.ts) utilisent les préfixes de 288 à 2 016 lots. Sept rapports identiques après progression. Pour chaque bras, somme des variations quotidiennes rapprochée de la valeur finale moins 40 000 USD, réalisé et latent rapprochés sans soustraire une seconde fois les frais. Positions et ordres en attente à minuit, sans liquidation finale. Révision C altérée : lecture refusée.
- **V4** — [Veille](../../apps/agent/test/abc-experiment/watch.test.ts) sur lecteur indépendant et journal d’alertes séparé ; avertissement à +5 min, critique à +15 min. Suites antérieures : activation 36/36, pilote 9/9, veille 32/32. Suite dédiée P1.9d : 35/35.

## Avant toute mise en service

Aucun déclencheur, déploiement, ordre réel ou accès aux études réservées. Le [lecteur ponctuel](paper-abc-public-2026-12-20.md) ne constitue pas un ordonnanceur. Il faudra valider séparément l’artefact et la cible : manifeste, parité numérique V1, veille, STOP, budget et approbation explicite. La [compatibilité locale](paper-abc-activation-2026-12-20.md) ne vaut pas attestation d’un autre moteur. Si les conditions manquent le 23 janvier à 00:00 UTC, ne pas décaler la fenêtre.
