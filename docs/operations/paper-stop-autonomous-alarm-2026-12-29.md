# Pilote C — confirmation des alarmes de qualification, 29 décembre 2026

**Le premier cycle et son transfert passent localement. Le banc Cloudflare reste en veille.** La concurrence reproduite après l’[échec de 02:18 UTC](paper-stop-autonomous-x64-2026-12-29.md) ne permet plus à l’alarme de remplacer son échéance avant confirmation. Cela ne démontre ni la cause exacte de l’échec distant ni la capacité à traiter 288 cycles sur cible. [Mesures expurgées](evidence-paper-stop-autonomous-alarm-2026-12-29.json).

**Suite sur cible.** L’[essai de 09:32 UTC](paper-stop-autonomous-x64-isolation-2026-12-29.md) a atteint le moteur, puis a été arrêté sur `PULSE_ACK` avant publication de C1.

## Ce qui a changé

L’accord sur [P2.1z10c](../../models/paper-stop-autonomous-early.md) couvre la correction locale, pas une nouvelle publication. Le [propriétaire](../../apps/agent/test/stop-autonomous/early-worker.mjs) et le [contrôle](../../apps/agent/test/stop-autonomous/early-control-worker.mjs) confirment chacun leurs écritures de qualification. La [section protégée](../../apps/agent/test/stop-autonomous/early-alarm.mjs) ordonne les opérations déjà engagées et suspend la livraison de nouveaux événements avec `blockConcurrencyWhile`. Elle vérifie l’échéance exacte après `sync()` et refuse tout résultat tardif. L’alarme reste à **+1 ms** et la pulsation doit toujours être acquittée en **moins de 2 s**.

Le calcul, le conteneur, les appels entre Workers et le traitement de l’arrêt restent hors de cette section. Un STOP déjà reçu révoque les opérations en cours ; un nouvel événement distant peut attendre la fin d’une courte confirmation SQLite, pas celle du calcul. Une écriture tardive ne doit pas réarmer l’objet. Une ligne `STOPPED` en attente de synchronisation n’est pas une confirmation. Seul le banc synthétique actif émet le [premier motif technique par instance](../../apps/agent/test/stop-autonomous/x64-witness.mjs), sans exception brute, identifiant ni donnée économique. La trace ne pilote aucune décision.

## Vérification de la correction

| Exigence | Tests et résultat |
|---|---|
| V6-R1 — entrelacement | [Propriétaire](../../apps/agent/test/stop-autonomous/early-alarm-race.test.mjs), `+3ms, release sync gates…` : dans les deux ordres de libération, relecture `WAIT → QUEUED → BUSY → WAIT`, un seul calcul. `ACK after…` : 1 999 ms admis, 2 000 ms refusé. |
| V6-R1 — défaillances | Même suite, `initial WAIT fences…`, `no ACK…`, `STOP preempts…`, `pending…`, `a stalled commit expires…`, `losing final sync…`, `…never retries or restarts` : doublon, échéance absente ou remplacée, panne des trois opérations de stockage, STOP pendant chaque phase, perte d’objet et sortie de calcul. [Contrôle](../../apps/agent/test/stop-autonomous/early-control-alarm.test.mjs), `queued wake and duplicate…`, `early delivery…`, `STOP during…`, `a substituted deadline…`, `lost terminal sync…` : aucun RPC en section protégée, aucun faux succès. 41 + 14 cas. |
| V6-R2 — intégration | [Alarmes workerd](../../apps/agent/test/stop-autonomous/early-race-workerd.test.mjs), `real workerd alarms and independent STOP: TRANSFER` et `REFUSAL`. Départ par le contrôle ; aucune invocation manuelle d’alarme. [Horloge translatée](../../apps/agent/test/stop-autonomous/early-race-workerd-fixture.mjs) sans raccourcir les durées, moteurs interceptés localement. |
| V6-R2 — isolation | [Compilation x64](../../apps/agent/test/stop-autonomous/x64-stage.test.mjs), `the bench records only the first closed refusal…` et `rejects substitutions…` ; [paire privée](../../apps/agent/test/stop-autonomous/x64-workerd.test.mjs), `real private pair denies HTTP…` ; [paire à double usage](../../apps/agent/test/stop-autonomous/early-stage.test.mjs), `two reproducible private builds…`. Aucun diagnostic x64 dans le chemin d’exploitation ou les replis. |

**Transfert C1.** Six messages observés pour la révision 1 : `CANDIDATE` puis `PUBLISH` du producteur, du premier lecteur, puis du producteur suivant après transfert. Deux démarrages simulés. Le STOP prématuré volontaire conduit à `FAILED`, pas à une qualification. **Refus injecté.** Le premier `CANDIDATE` reçoit une erreur : zéro étape, code `STEP`, sans second essai. Dans les deux cas, moteur arrêté, alarmes absentes des deux côtés et aucun appel au marché.

## Reproduction hors publication

Sur `e1958b0`, dépendances et modèles construits, depuis la racine :

```sh
pnpm --filter @dodash/models check
pnpm --filter @dodash/models test
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early- test/stop-autonomous/x64 --maxWorkers=2
python3 -B apps/agent/test/stop-autonomous/early-native-test.py
python3 -B apps/agent/test/stop-autonomous/x64-check-test.py
```

Les 58 cas `V6-R1` et `V6-R2` sont inclus dans les 230 tests ciblés réussis (25 fichiers). Le test facultatif de journée signée V5 est ignoré ; sa [répétition antérieure](paper-stop-autonomous-handoff-2026-12-28.md) n’est pas une exécution du correctif. Dix tests Python réussis. Les deux constructeurs [x64](../../apps/agent/test/stop-autonomous/x64-stage.mjs) et [EARLY](../../apps/agent/test/stop-autonomous/early-stage.mjs) ont compilé chacun deux fois leurs profils avec `cf deploy --dry-run`, référence fictive, minute historique et sans clés de confiance. Les six préassemblages régénérés correspondent aux deux jeux d’artefacts, cartes comprises. Image et contexte inchangés ; les replis restent identiques aux modules v2. Les nouveaux modules actifs locaux ne sont pas publiés.

## Contrôle distant en lecture seule

À partir de 08:16 UTC, les deux Workers privés sont toujours chacun à 100 % sur leur v2 de veille. Les listes affichent désormais un objet par namespace. Les identifiants concordent avec les traces v1. Un nouvel export par identifiant de chaque objet est identique octet pour octet aux copies de l’incident : `FAILED`, échéance nulle, aucune alarme. Zéro instance active ou en démarrage. Inventaire stable : 45 Workers, 6 applications, 21 namespaces ; service historique v7 intact. Aucune nouvelle minute programmée, aucune suppression, aucun marché. Un nouvel essai exige deux objets distincts, un protocole et un accord propres.
