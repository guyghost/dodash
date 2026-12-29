# Pilote C — audit de clôture de la qualification, 29 décembre 2026

**Les cinq paires valides passent, les 31 autres sont refusées.** L’audit de clôture ne compare plus les heures de deux machines. Un arrêt confirmé du propriétaire ne suffit pas à valider la paire si le contrôle n’a pas reçu la preuve. [Mesures locales](evidence-paper-stop-autonomous-closure-2026-12-29.json) · [Modèle](../../models/paper-stop-autonomous-early.md) · [Revue](../../models/paper-stop-autonomous-early.review.md).

L’accord P2.1z10f couvre uniquement V6-F1/F2 en local. Pas de publication, d’appel au marché, d’ordre, de lancement du pilote ni de suppression. Le dernier état distant vérifié reste la [veille v4 du banc privé](paper-stop-autonomous-x64-isolation-2026-12-29.md). Le décalage testé n’est pas une mesure de celui de Cloudflare et ne prouve pas la cause du précédent veto.

## Ce que les deux journaux prouvent

1. Le [contrôle](../../apps/agent/test/stop-autonomous/early-control-worker.mjs) confirme son ouverture en SQLite avant d’en envoyer l’identifiant, sa version et la minute M au [propriétaire](../../apps/agent/test/stop-autonomous/early-worker.mjs). Celui-ci les conserve avant de confirmer l’ouverture. Aucun ticket ne peut remplacer une session.
2. Les deux objets enregistrent le dernier identifiant de pulsation confirmé. Le défi reste éphémère. Si la dernière confirmation arrive en `STOP_READY`, le propriétaire actualise l’heure de pulsation **sans repousser l’alarme déjà armée**.
3. Après la fin des 288 étapes et l’arrêt du moteur vide, le propriétaire enregistre la clôture, synchronise et relit avant de rendre son reçu. Le contrôle vérifie [la forme et les identifiants](../../apps/agent/test/stop-autonomous/early-closure.mjs), redemande une observation, confirme le nettoyage et relit son propre verdict. `observe()` à deux champs ne remplace jamais le reçu. Un arrêt répété ne crée pas une nouvelle clôture.
4. [L’audit Python](../../apps/agent/test/stop-autonomous/early-check.py) rapproche M, les deux versions et les trois identifiants d’événements. Les cinq identifiants sont distincts. Chaque début appartient à la minute M. Sur chaque horloge, la fin doit être comprise entre la dernière pulsation incluse et la première des limites suivantes exclue : pulsation + 60 s, début + 30 min, 2 janvier 2027 à 22:00 UTC.

Les reçus relient des exports de confiance ; ils ne prouvent ni leur provenance ni l’image exécutée. Le [vérificateur x64](../../apps/agent/test/stop-autonomous/x64-check.py) exige toujours les versions et la minute observées indépendamment, deux copies stables par objet et le rejeu économique. Les anciens schémas sont rejetés en mode apparié : reproduire les dossiers antérieurs avec leur code d’origine, sans migration. Le mode journal seul ne change pas.

## Vérifications nommées

| Cas | Résultat |
|---|---|
| V6-F1 — [ouverture](../../apps/agent/test/stop-autonomous/early-worker.test.mjs), `no opening…`, `racing and repeated opens…` ; [contrôle](../../apps/agent/test/stop-autonomous/early-control-alarm.test.mjs), `opening synced…`, `commit…` | Aucun départ sans ticket exact, aucun remplacement. Ouverture confirmée avant RPC et dernier ACK relu après écriture et redémarrage. |
| V6-F1 — [propriétaire](../../apps/agent/test/stop-autonomous/early-alarm-race.test.mjs), `concurrent STOP…`, `final sync…`, `a final ACK…` | Reçu identique à froid. Un test ajouté en revue a reproduit une fausse réussite à +99 ms après un ACK à +100 ms. Après correction : +99 ms et +60 000 ms refusés ; +100 ms et +59 999 ms admis. La borne reste celle d’avant le dernier ACK. |
| V6-F1 — contrôle, `invalid stop receipt…`, `STOP during terminal…`, `post-sync…`, `cold inspection…` | Reçu perdu, discordance, substitution, alarme ou veto pendant une attente : aucune promotion. |
| V6-F1 — [workerd](../../apps/agent/test/stop-autonomous/early-control.test.mjs), `one Cron, 288 independent alarms…` | Contrôle réel, propriétaire simulé, horloge accélérée : une ouverture, 288 confirmations, un seul arrêt, aucune alarme résiduelle. |
| V6-F1/F2 — [deux adaptateurs SQLite](../../apps/agent/test/stop-autonomous/early-closure.test.mjs), `288 simulated steps…`, `a lost final response…`, `Python accepts…` | Calcul simulé, horloges injectées, sans latence. Six bases par rôle, lues directement en Python : cinq paires acceptées à Δ = 0, ±1 et ±10 ms ; 30 croisements et une réponse perdue refusés. Dans ce dernier cas : propriétaire `STOPPED`, contrôle `FAILED`, sans réouverture. Test de `stopped()` uniquement. |
| V6-F2 — [tests Python](../../apps/agent/test/stop-autonomous/early-closure-test.py), `test_receipts_not_remote_clock_order`, `test_crossed_pair_and_independent_substitutions`, `test_five_distinct…`, `test_probe_utc…`, `test_local_deadlines…`, `test_terminal_fields…`, `test_new_schema…` | Contrôles indépendants des horloges, identifiants, phases, échéances, schémas, colonnes et doubles copies. |

## Vérification complémentaire sous workerd

**288 confirmations en 293,095 s, deux `STOPPED`, aucune alarme.** Cette fois, les deux adaptateurs et leurs alarmes ont fonctionné ensemble en temps réel. Seul le calcul de session a été remplacé par un compteur ; le moteur vide de fin était simulé (un démarrage, zéro requête financière). Le propriétaire a conservé le dernier identifiant acquitté. Il s’est arrêté 1 009 ms après sa dernière pulsation, le contrôle 1 010 ms après la sienne, chacun selon sa propre horloge.

Sonde ponctuelle, hors suite : utiliser le même [assemblage local `race`](../../apps/agent/test/stop-autonomous/early-race-workerd-fixture.mjs) pour les deux rôles de [localEarlyPair](../../apps/agent/test/stop-autonomous/early-workerd.mjs), avec le port `service` de `earlySyntheticServices`, sans port marché. Dans cette seule copie en mémoire, remplacer l’appel à `earlyQualification` par une session dont `step` rend `RUNNING` puis `SEALED` à 288, et `stop` rend `COMPLETE` seulement à 288. Origine murale 13 s avant le départ, décalage injecté de −10 ms côté propriétaire. Un seul `control.start()`, puis observations toutes les 850 ms, sans appeler les alarmes. Le premier lancement de la sonde en mode ESM s’était interrompu avant création des objets (`require` indisponible dans un fil auxiliaire) ; exécution en entrée Node standard dans un nouveau répertoire privé.

Après arrêt de workerd, [capture](../../apps/agent/test/stop-autonomous/early-native.py) de deux copies par rôle. Intégrité SQLite, absence d’alarme et égalité par rôle vérifiées. Les quatre combinaisons de copies passent `stopped()`. Le vérificateur complet retourne bien `INVALID_JOURNAL` : les tables économiques sont absentes. Aucune qualification native n’est déduite de ce résultat.

## Reproduction locale

Sur `dce0c27`, dépendances construites :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models test
PAPER_EARLY_CROSS_CHECK=1 pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early- test/stop-autonomous/x64 --maxWorkers=2
python3 -B apps/agent/test/stop-autonomous/early-closure-test.py
python3 -B apps/agent/test/stop-autonomous/early-native-test.py
python3 -B apps/agent/test/stop-autonomous/x64-check-test.py
```

376 tests ciblés réussis dans 27 fichiers, dont 72 V6-F1, un V6-F2, 68 [V6-E](paper-stop-autonomous-pulse-2026-12-29.md), 58 [V6-R](paper-stop-autonomous-alarm-2026-12-29.md) et trois V6-D1. Journée signée V5 facultative non exécutée. 17 tests Python réussis. Les constructeurs [x64](../../apps/agent/test/stop-autonomous/x64-stage.mjs) et [EARLY](../../apps/agent/test/stop-autonomous/early-stage.mjs) ont compilé deux fois chacun des six profils hors ligne, avec référence de test, sans clés de confiance, minute historique du 29 décembre à 02:18 UTC. Préassemblages régénérés, tailles, empreintes et cartes disponibles vérifiés. Les quatre profils actifs contiennent les contrôles de reçus, les deux replis n’en contiennent pas.

**Régression.** En environnement nettoyé, `VITEST_MAX_WORKERS=2 pnpm test --concurrency=1 --env-mode=loose` : 20/20 tâches, dont 11 en cache, 5 253 tests Vitest réussis et 30 ignorés (dont le contrôle croisé Python exécuté séparément ci-dessus). Parmi les réussites : 1 930 modèles, 2 705 agent et 319 backtest. `pnpm check` : 20/20. `pnpm lint` : deux avertissements CSS préexistants ; Biome propre sur les 18 fichiers JavaScript modifiés ou ajoutés.

**Ne pas publier ces fichiers.** Les identités x64 ont déjà servi. Une nouvelle qualification native de 288 cycles nécessite deux objets neufs, une revue et un accord distinct. Avant le [lancement](paper-stop-autonomous-handoff-2026-12-28.md#ce-qui-débloquerait-le-lancement), examiner séparément les comparaisons d’horloges du canal signé, authentifier les douze émetteurs et vérifier les contrôles indépendants. Le candidat du 31 janvier reste distinct.
