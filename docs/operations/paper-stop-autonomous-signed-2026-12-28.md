# Pilote paper C — journée signée hors ligne

28 décembre 2026 UTC · P2.1z8 · [Modèle](../../models/paper-stop-autonomous-signed.md) · [Revue](../../models/paper-stop-autonomous-signed.review.md) · [Mesures expurgées](evidence-paper-stop-autonomous-signed-2026-12-28.json)

**Lancement bloqué : 288 publications, mais pas de rapprochement natif final.** Le journal confirme la dernière décision puis `FINISH`. La tranche de 120 s expire avant `RECONCILED`. Le veto `UNCERTAIN` interdit toute reprise de ce journal, même si les comptes sont justes. La [sonde sur IP partagée](paper-stop-autonomous-shared-2026-12-28.md#réveil-anticipé) reste une preuve distincte de connectivité ponctuelle. Aucune lecture de marché ni modification de Cloudflare ici.

## Ce que l’exercice vérifie

- **Admission.** La [session](../../apps/agent/test/stop-autonomous/signed-session.mjs) consomme une seule fois le résultat de sa propre inspection. Le test utilise dix paires de clés Ed25519 éphémères, une cible fictive, six justificatifs et une qualification substituée par identité dans Vitest uniquement. La transition économique est bien `ARM`, pas `SIMULATE`. Ni le diagnostic, ni une copie du droit, ni le Worker de répétition ne peuvent acquérir ce journal. Le banc n’est pas un point d’entrée déployable.
- **Production.** Quatre séries de 201 bougies puis 287 séries de quatre paires, horloge accélérée, réponses locales et premier carnet volontairement au contact du stop. Calcul natif C en processus enfant ; le test du port privé est distinct. Les six sorties au premier contact sont imposées par le scénario, pas une mesure de rentabilité ou de charge maximale. Les 1 158 appels injectés représentent 24 216 unités internes (`4 × 24 + 287 × 4 × 21 + 6 × 2`), pas des requêtes Internet ni une facture.
- **Propriété.** L’alarme du banc Node appartient à l’adaptateur, pas au fichier SQLite. La supervision est pilotée séparément du calcul. Les 479 alertes ont un accusé synthétique ; le renouvellement rattache la tranche en attente à la nouvelle tête. La reprise testée à C1 conserve la référence privée dans le même processus, avec un nouveau calculateur et un nouveau propriétaire. Elle ne prouve pas une reprise après perte de cette référence ni une récupération tardive sur cible.
- **Clôture.** Le [suivi incrémental](../../apps/agent/test/stop-autonomous/signed-cold.mjs) recalcule les préfixes confirmés. Un second moteur doit repartir de zéro, vérifier les données brutes et les frais jusqu’à `FINISH`, puis fournir le même reçu après relecture stable. Le [contrôle](../../apps/agent/test/stop-autonomous/control.mjs) borne la tranche en temps réel, même si l’horloge économique reste immobile. Le délai de 30 min de Vitest ne concerne que le banc complet.

## Contrôle indépendant

Le [vérificateur Python](../../apps/agent/test/stop-autonomous/signed-check.py) ouvre un fichier fermé en lecture seule et contrôle l’intégrité SQLite, les fragments, les empreintes des événements et des accusés, la filiation de la tranche, les débits, les grilles, les réservations et les comptes en décimal à 10⁻⁹ USD. Il vérifie les exécutions passives et le prix moyen pondéré sur la profondeur des six ventes, commissions comprises. Il ne valide ni les signatures originales ni les indicateurs natifs. Son périmètre est ce scénario de premier contact uniquement.

Deux exercices séparés, chacun avec ses propres clés, défi et base. Le premier dure 428,972 s ; le second, avec le chronomètre d’annulation et les contrôles de propriété renforcés, 355,510 s. Les événements, états et charges utiles décodés à partir de la ligne 2 sont identiques ; les racines des journaux sont distinctes.

**Sur le second exercice**, le dernier réveil dure 120,012 s, nettoyage compris. Le rejeu à froid occupe 118,517 s **avant annulation** : ce n’est pas sa durée complète, qui reste inconnue. Le suivi incrémental a donc atteint `FINISH`, mais le second rejeu n’a pas fourni sa preuve à temps. L’alarme du banc est absente après l’arrêt. Cette mesure locale n’établit pas le temps de calcul sur Cloudflare.

Dans chaque journal : 2 796 événements, 2 795 accusés. Le parent de la tranche 1 447 est la ligne 2 786, avant la dernière réservation. `PUBLISH` à 2 794, `FINISH` confirmé à 2 795, `HALT` à 2 796. La tranche reste marquée `RUNNING` avec veto durable et propriétaire économique révoqué ; elle ne peut pas être reprise. Le vérificateur retourne **`HALTED_UNRECONCILED` (2)**, jamais `MATCH` (0). Treize altérations sur copies privées ont donné `INVALID_JOURNAL` (1), y compris des frais altérés avec chaînes recalculées.

## Prochaine décision

Je recommande de **commencer le second rejeu depuis zéro avant la dernière clôture**. Un lecteur natif neuf, distinct du producteur et du premier suiveur, pourrait rattraper le journal par préfixes confirmés pendant les intervalles entre deux cycles. Chaque tranche resterait bornée à 120 s. Après `FINISH`, il resterait à vérifier le suffixe, les deux lectures stables et le reçu final avant expiration du bail et de la veille. Un retard, une rupture de chaîne ou la perte du lecteur interdiraient toujours la clôture. C’est une proposition à modéliser et à approuver, pas une modification du protocole testé.

Avant exploitation, il faudra aussi qualifier la version active sur cible, son coût et son arrêt indépendant, libérer exclusivement le 31 janvier 2027, vérifier les pièces réelles et obtenir l’accord de lancement. La veille v7 est le dernier état [constaté](paper-stop-autonomous-shared-2026-12-28.md#réveil-anticipé), pas une nouvelle inspection. Le [retrait des anciennes instances](paper-stop-autonomous-retirement-2026-12-27.md) reste conditionné à un remplacement éprouvé et à des archives vérifiables.

## Correspondance des tests

| Exigence | Tests nommés | Résultat |
|---|---|---|
| V1 — admission | [Acteur](../../models/paper-stop-autonomous-signed.machine.test.ts) `matches the reducer from admission…` ; [réducteur](../../models/paper-stop-autonomous-signed.test.ts) `only accepts the exact confirmed first ARM head…`, `keeps vetoes stable…` ; [admission](../../apps/agent/test/stop-autonomous/signed-admission.test.mjs) `one immutable shared DAY binding…`, `tampering, foreign challenges…`, `fixed-profile VERIFIED…` | Conforme localement. |
| V2 — SQLite et reprise | [Journal](../../apps/agent/test/stop-autonomous/signed-journal.test.mjs) `ARM … at sync`, `no recovery with %s handoff`, `WATCH and verified cold recovery…` ; [session](../../apps/agent/test/stop-autonomous/signed-session.test.mjs) `a refused rival…`, `session STOP wins ARM synchronization…`, `early alarms…` | Refus des écritures concurrentes, d’un préfixe corrompu et d’un transfert incertain ; alarme dupliquée sans effet. |
| V3 — collecte, veille et STOP | [Session](../../apps/agent/test/stop-autonomous/signed-session.test.mjs) `early alarms, 1.9 s independent alert…`, `a missing renewal…`, `waking 501 ms late…`, `429 consumes every reservation…`, `independent STOP interrupts…` ; [port privé](../../apps/agent/test/stop-autonomous/signed-engine.test.mjs) `private DAY port flushes C3 headers…` | Deux premières grilles et transfert validés ; vente SOL unique devant le candidat concurrent, socket Unix sans `fetch`. |
| V4 — témoins et fermeture | [Rejeu](../../apps/agent/test/stop-autonomous/signed-cold.test.mjs) `incremental and cold C1 recomputation…` ; [réducteur](../../models/paper-stop-autonomous-signed.test.ts) `demands exact FINISH…` ; [contrat historique à plat](../../apps/agent/test/stop-autonomous/finish.test.mjs) `a flat 288-cycle contract…` ; [journée native](../../apps/agent/test/stop-autonomous/signed-session.test.mjs) `288 signed DAY native publications, independent replay and durable closure` | Témoins divergents refusés. **Journée native en échec** ; les tests courts et le contrat à plat ne la remplacent pas. |

## Régression

`pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` : 20 tâches sur 20, dont 1 911 tests modèles, 319 backtest et 2 302 agent réussis. Les 28 tests agent ignorés par défaut comprennent l’exercice long V4, exécuté séparément et **en échec deux fois**. La première régression avait dépassé les 5 s d’un [test historique](../../apps/agent/scripts/paper-stop-autonomous-replay.test.mjs) cumulant trois démarrages de processus. Les cas « ancienne génération », « trou » et « vente omise » sont désormais indépendants, sans allongement des délais. `pnpm lint` : deux avertissements CSS préexistants. Le module de répétition workerd utilise le refus par défaut, sans le vérificateur de qualification Node.

## Reproduction hors ligne

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-signed
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/signed-
# Exercice long explicite : journal neuf à chaque fois. Ne pas réutiliser un dossier.
umask 077
D=$(mktemp -d)
TMPDIR="$D" PAPER_SIGNED_DAY=1 pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/signed-session.test.mjs -t 'V4:'
# Après fermeture, même si Vitest a signalé un échec :
python3 -B apps/agent/test/stop-autonomous/signed-check.py "$D"/signed-day-*/owner.sqlite
```

Ne jamais publier les bases, les pièces, les clés ou les journaux bruts. Le contexte de l’image native conserve l’empreinte `79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95`. Il ne s’agit pas d’une qualification de la version active du Worker.
