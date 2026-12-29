# Pilote C — pulsations de qualification, 29 décembre 2026

**Le cinquième échange et le transfert du premier cycle passent localement.** Le test ne compare plus deux horloges distantes. Les écarts de −1 et +1 ms qui provoquaient un refus sur `f80f750` sont acceptés sur `8eaade9`. Un accusé arrivé à 2 000 ms provoque toujours l’arrêt, même après écriture du propriétaire. La cause exacte de l’[échec Cloudflare de 09:32 UTC](paper-stop-autonomous-x64-isolation-2026-12-29.md) reste inconnue. [Mesures locales](evidence-paper-stop-autonomous-pulse-2026-12-29.json).

L’accord sur [P2.1z10e](../../models/paper-stop-autonomous-early.md) couvre seulement les vérifications locales. Aucun déploiement, accès au marché, ordre, effacement ou lancement du pilote. Le dernier état distant vérifié est la veille v4. Les identités x64 des assemblages de test ont déjà servi : **ne pas publier ces assemblages**.

## Échange et limites

Le [contrôle](../../apps/agent/test/stop-autonomous/early-control-worker.mjs) envoie `PREPARE(id)` au [propriétaire](../../apps/agent/test/stop-autonomous/early-worker.mjs), reçoit `CHALLENGE(id, nonce)`, renvoie `CONFIRM(id, nonce)` et attend `ACK(id, nonce)`. Deux appels sur le même RPC privé `pulse`, aucun horodatage transmis. La [fenêtre locale](../../apps/agent/test/stop-autonomous/early-pulse.mjs) du contrôle couvre les deux appels **et** la confirmation de son réveil. Celle du propriétaire part de la préparation et couvre la confirmation SQLite. Chaque fenêtre expire à 2 s ou à l’échéance antérieure de surveillance, au premier des deux termes. Les contrôles UTC ne changent pas.

Seul un défi préparé et confirmé en `WAIT` sur la même progression autorise une étape. La préparation ne modifie ni l’alarme ni la durée de vie. Une étape qui finit entre les messages n’en autorise pas une seconde. Les identifiants préparés restent en mémoire, sans éviction, jusqu’à 1 800 par session. Un redémarrage ne restitue pas la session. Si l’accusé se perd après une écriture, le contrôle demande STOP : ce n’est ni une annulation de l’écriture ni une raison de rejouer le message. Les [motifs fermés](../../apps/agent/test/stop-autonomous/x64-witness.mjs) ne contiennent ni données échangées ni exception.

## Preuves et reproduction

| Cas | Observation |
|---|---|
| V6-E1 — [deux adaptateurs SQLite](../../apps/agent/test/stop-autonomous/early-pulse.test.mjs), `owner offset…`, `local timeout…` | Ouverture du moteur suspendue, zéro latence simulée. Au cinquième échange en `BUSY`, succès avec écarts constants de 0 et ±10 s, passage de 0 à ±1 ms, de −10 à +25 ms et de +10 à −25 ms. Un accusé retardé à 2 s après écriture entraîne deux échecs stables, sans reprise ni alarme. |
| V6-E1 — [propriétaire](../../apps/agent/test/stop-autonomous/early-alarm-race.test.mjs), `local challenge age…`, `a challenge from…`, `reject a prepared id…`, `a duplicate CONFIRM…` | 1 999 ms admis, 2 000 ms refusé. Pas de crédit différé après `QUEUED` ou `BUSY`, ni d’extension de `STOP_READY`. Rejeu, chevauchement, perte de session, saturation, ancien format et substitution refusés. |
| V6-E1 — [contrôle](../../apps/agent/test/stop-autonomous/early-control-alarm.test.mjs), `a fresh UUIDv4 pair…`, `never receives a fresh two-second timer…`, `WAIT…` | Budget partagé, recul d’horloge et expiration vérifiés jusque dans `setAlarm`, `sync` et `getAlarm`. STOP pendant chaque RPC. Le champ non énumérable `Symbol.dispose` ajouté par workerd est toléré uniquement comme fonction sur une réponse, testé par `only RPC replies…`. |
| V6-E2 — [deux objets workerd](../../apps/agent/test/stop-autonomous/early-race-workerd.test.mjs), `owner behind…`, `owner ahead…` | Alarmes réelles, moteur intercepté, premier retour suspendu. À −10 s, cinquième échange acquitté puis six messages `CANDIDATE`/`PUBLISH` de la révision 1, transfert compris, avant STOP volontaire. À +10 s, substitution du cinquième défi : `PULSE_CHALLENGE`, quatrième pulsation conservée, aucune étape terminée. Dans les deux cas, moteur arrêté, alarmes absentes et [replis inertes sur les mêmes bases](../../apps/agent/test/stop-autonomous/early-race-workerd-rest.mjs). |
| V6-E2 — [contrôle sous workerd](../../apps/agent/test/stop-autonomous/early-control.test.mjs), `independent STOP…`, `one Cron, 288 independent alarms…` | Interruption de chaque RPC. Avec propriétaire simulé et horloge accélérée : 288 préparations, 288 confirmations, un seul arrêt. Ce ne sont pas 288 exécutions du moteur Linux. |

Sur `8eaade9`, après construction des dépendances :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models test
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early- test/stop-autonomous/x64 --maxWorkers=2
python3 -B apps/agent/test/stop-autonomous/early-native-test.py
python3 -B apps/agent/test/stop-autonomous/x64-check-test.py
```

302 tests ciblés réussis, dont 64 V6-E1, 4 V6-E2, 58 [V6-R](paper-stop-autonomous-alarm-2026-12-29.md) et 3 [V6-D1](paper-stop-autonomous-x64-isolation-2026-12-29.md). Une journée signée V5 facultative ignorée. Dix tests Python réussis. Les deux constructeurs [x64](../../apps/agent/test/stop-autonomous/x64-stage.mjs) et [EARLY](../../apps/agent/test/stop-autonomous/early-stage.mjs) ont compilé deux fois chaque profil en mode `--dry-run`, sans clés de confiance, référence fictive et minute historique du 29 décembre à 02:18 UTC. Les six préassemblages régénérés, les deux copies compilées et les cartes disponibles concordent.

**Régression.** `pnpm check` : 20/20 tâches. `pnpm lint` : deux avertissements CSS préexistants, Biome propre sur les 19 fichiers de code et tests. Au premier passage, [fermeture de la connexion TLS locale](../../apps/agent/test/stop-autonomous/link-tls.test.mjs) en échec sur `ECONNRESET`. Sans changement du test ni du transport, 7/7 tests TLS réussis isolément, puis `VITEST_MAX_WORKERS=2 pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé : 20/20 tâches dont 11 en cache, 5 180 tests Vitest réussis, 29 ignorés. Dont 1 930 modèles, 2 632 agent et 319 backtest. L’échec TLS intermittent n’est pas expliqué par cette relance.

## Comparaisons entre horloges encore présentes

Ces chemins sont **inchangés sur `8eaade9`**. Une réussite locale du protocole technique ne les valide pas. La [correction ultérieure de l’audit de clôture](paper-stop-autonomous-closure-2026-12-29.md) ne modifie pas le canal signé.

- Le [pilote signé](../../apps/agent/test/stop-autonomous/early-pilot.mjs) compare l’heure reçue du superviseur à son dernier `stamp`, à son heure de réception et à celle de sa réponse. L’identifiant et l’heure du message sont conservés dans `early_pulse`.
- Dans l’autre sens, le [superviseur](../../apps/agent/test/stop-autonomous/early-supervisor.mjs) situe l’alerte du pilote entre son envoi et sa réception, puis la réponse du pilote entre sa propre confirmation d’alerte et la réception finale. La [veille](../../apps/agent/test/stop-autonomous/watch.mjs) situe l’accusé d’alerte du superviseur entre deux lectures locales du pilote. L’aller-retour indépendant d’alerte doit être préservé ; la simple confirmation technique n’en tient pas lieu.
- Hors pulsation, l’[audit de clôture](../../apps/agent/test/stop-autonomous/early-check.py) appelé par [x64-check](../../apps/agent/test/stop-autonomous/x64-check.py) exige `opened ≤ start` et `finish ≤ closed` entre les deux bases. Un décalage pourrait faire refuser une clôture. Ne pas assouplir l’audit après observation du résultat. Le créneau UTC, la durée de chaque session et les échéances signées sont des contraintes distinctes.

**Sonde hors ligne de la clôture.** Appel isolé à `stopped(owner, control)` avec deux lignes SQLite synthétiques `STOPPED`, sans latence, UUID distincts, 288 étapes déclarées, échéances nulles. Contrôle ouvert à M + 13 s et clos 600 s plus tard. Propriétaire aux mêmes instants décalés de Δ, dernière pulsation 1 s avant sa fin. À Δ = 0, cette seule fonction accepte ; à −1 et −10 ms elle rejette l’ouverture, à +1 et +10 ms la fermeture (`INVALID_JOURNAL`). Une latence réelle peut absorber un décalage. Ce n’est ni un audit de journal complet ni une mesure distante.

Une nouvelle qualification native nécessiterait un accord et deux identités neuves, sans réutiliser les objets en échec. Avant [V7](paper-stop-autonomous-handoff-2026-12-28.md#ce-qui-débloquerait-le-lancement), examiner séparément la veille signée, authentifier les douze émetteurs et vérifier les contrôles indépendants. Ni choix d’une date ni retrait d’anciens services à ce stade.
