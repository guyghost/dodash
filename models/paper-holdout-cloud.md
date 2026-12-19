# P1.6b — Capture Cloudflare privée de janvier

Statut : normatif (2026-12-19). Activation distincte de l’implémentation.

## Constat

Le [planificateur local](paper-holdout-schedule.md) dépend du Mac. Le [banc](paper-cloudflare-lab.md) n’a ni cron ni stockage d’archives. Le remplacer par le collecteur exposerait inutilement un point d’entrée. Utiliser `dodash-paper-holdouts` sans route, avec le bucket privé `dodash-paper-holdouts-2027`. Aucun accès à la production.

## Résolution pure et effets

`resolveCloudHoldoutTick(scheduledTime, now) → BREAKOUT | ABC | SKIP | INVALID`. Cron UTC `*/5 0-16 5,22 1 *` ; traiter uniquement les deux dates exactes de 2027. Exiger horloge et événement cohérents ; l’horloge réelle, jamais celle du déclencheur seul, borne les requêtes. L’heure 16 sert à constater l’expiration. En dehors des fenêtres aucune requête marché. Retirer le cron après janvier ; garde d’année obligatoire même si le retrait est oublié.

- `TICK` → machine [P1.6a](paper-holdout-schedule.md) par étude, avec `inspect` et `capture` R2. Sérialiser les réveils via un Durable Object dédié par étude ou une écriture conditionnelle de bail borné. En concurrence `BUSY`. Persister le contrôle hors preuve. `failed` et `halted` exigent `RESET` explicite ; aucun reset automatique ni route de contrôle publique. Réutiliser les codes d’erreur typés, conserver les échecs durables et la relecture après écriture. Une indisponibilité de source attend le prochain réveil. Jamais de nouvelle requête si un objet existe déjà.
- `ARCHIVE_ABSENT` en fenêtre → demander les quatre séries publiques 5m à Hyperliquid, sans secret ni redirection, contrôler chaque départ et toutes les bougies avant publication. Reprendre l’encodage et les contrôles des [archives locales](../packages/backtest/scripts/holdout-archive.ts), sans processus SWI-Prolog dans le Worker. `CAPTURE_WRITTEN` seulement après création conditionnelle d’un unique objet enveloppe versionné par étude, contenant les octets exacts des données et du manifeste. Conflit ou résultat d’écriture incertain → relire sans écraser. Refuser le mauvais protocole, la contamination de simulation, les dates, le SHA ou la grille incohérents. Journaliser uniquement codes, heure, étude, empreinte.
- `EXPORT_REQUESTED` hors ligne après téléchargement autorisé → vérifier avant de créer les deux fichiers exclusifs dans un nouveau dossier, manifeste en dernier. Relire via le chargeur original, jamais exécuter les comparateurs automatiquement.

## Invariants

1. Même grille, paramètres et conditions de preuve que [P1.1b](paper-breakout-holdout.md) et [P1.6](paper-abc-holdout.md). Aucun résultat ou ajustement intermédiaire. Pas de double planification Mac et Cloudflare.
2. Simulation Cloudflare uniquement sur préfixe distinct, enveloppe marquée non exportable et transport simulé. Le Worker opérationnel n’expose ni fetch public, ni sélection d’horloge, ni accès au banc. Toute sonde distante temporaire reprend l’accès authentifié et borné du banc, sans route d’écriture de preuves réelles.
3. Pas de nouvelle ressource ou de coût sans autorisation. Pour arrêter la collecte, retirer les déclencheurs sans toucher au bucket. Ne pas supprimer les preuves.

## Vérification requise

- V1 : année, deux dates, expiration, événement en retard, horloge invalide et garde par requête.
- V2 : quatre séries de 4 808 bougies, intégrité, compatibilité d’export des deux protocoles et refus d’une simulation.
- V3 : concurrence, panne de source, conflit, reprise et état stable sans écrasement.
- V4 : vérifier sur Cloudflare la création conditionnelle R2, la relecture et l’isolation des tests ; après accord d’activation vérifier cron, stockage privé et absence de route publique du collecteur.
