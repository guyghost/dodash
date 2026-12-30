# Pilote C — supervision signée et canal R2, 29 décembre 2026

**Le pilote reste en veille.** Le compartiment R2 dédié est créé, vide et sans accès public constaté. Le correctif de supervision est local. Il n’y a pas encore d’émetteurs opérationnels configurés, de Worker de contrôle d’exploitation déployé, de qualification V7 ni de créneau réservé. La [qualification native](paper-stop-autonomous-x64-receipts-2026-12-29.md) reste celle du banc synthétique distinct.

**30 décembre, 11:02 UTC.** [Retrait des deux anciens Cron confirmé](paper-stop-autonomous-cron-2026-12-30.md) ; les quatre listes sont vides. [Organisation proposée des douze rôles sur Cloudflare](paper-stop-autonomous-issuers-2026-12-30.md), sans création de clés ni attribution de droits.

## À fournir avant la compilation d’exploitation

1. Désigner les détenteurs des douze rôles. Chaque émetteur conserve sa clé privée hors de l’application et remet uniquement son identifiant et sa clé **publique** Ed25519 par un canal authentifié. Confirmer indépendamment l’association de chaque rôle à son détenteur et à sa clé. Ne pas générer les douze signatures dans le pilote, réutiliser les identités de test ou déposer les clés dans la boîte R2.
2. Copier le [gabarit public](../../apps/agent/test/stop-autonomous/early-trust-template.json) hors du dépôt. Conserver `owner: early-pilot-owner`. Pour chaque rôle, `issuer` est un identifiant distinct de 1 à 128 caractères ASCII, début alphanumérique puis lettres, chiffres, `.`, `_`, `:` ou `-`. `key` est une clé publique brute distincte de 32 octets représentée par 64 caractères hexadécimaux minuscules, non nulle. Pas de PEM, de champ supplémentaire ou de valeur échappée. Fichier ordinaire UTF-8 sans BOM, 8 192 octets maximum, pas de lien symbolique.
3. Faire établir séparément l’empreinte de référence de l’inventaire vérifié : SHA-256 du JSON UTF-8 compact dont les propriétés sont triées récursivement par nom, sans saut de ligne final. Le [codec](../../apps/agent/test/stop-autonomous/early-admission-codec.mjs) définit cette représentation. Ne pas recopier comme référence l’empreinte affichée pour le fichier en cours de contrôle.

```bash
# Depuis la racine ; les deux variables désignent le fichier public et la référence indépendante.
node apps/agent/test/stop-autonomous/early-trust.mjs "$INVENTAIRE_PUBLIC" "$EMPREINTE_INDEPENDANTE"
```

Le [comparateur hors ligne](../../apps/agent/test/stop-autonomous/early-trust.mjs) retourne `BLOCKED` pour le gabarit vide ou un fichier non conforme, `MISSING_REFERENCE` si la référence manque, `MISMATCH` si elle diverge. Seul `MATCH` sort avec le code 0. **Tous** les résultats portent `NOT_AUTHORIZED`. La comparaison ne vérifie ni la possession des clés privées, ni l’identité des détenteurs, ni leur accord. Elle ne modifie aucun fichier ou paramètre de déploiement. L’[assemblage](../../apps/agent/test/stop-autonomous/early-stage.mjs) doit recevoir explicitement les mêmes données publiques vérifiées ; le registre réel sans inventaire reste bloqué par `MISSING_TRUST`.

| Rôles | Responsabilité à organiser |
|---|---|
| `COMMAND`, `REMOTE`, `CALENDAR`, `PILOT` | Dossier, preuve distante antérieure, réservations et statut du pilote. Le pilote reste `UNVERIFIED` avant sa journée. |
| `ARTIFACT`, `NUMERIC_PARITY`, `WATCH`, `STOP`, `BUDGET`, `APPROVAL` | Six justificatifs distincts et vérifiés sur la cible : version, parité, veille, arrêt, capacité et décision sur le créneau. |
| `AUDITOR` | Attester indépendamment la qualification définitive, les deux versions, les exports, la clôture et le retrait du déclencheur. |
| `OBSERVER` | Recontrôler la disponibilité et les preuves sur la cible au moment de la remise, pour le défi courant. |

Les dix premiers émetteurs signent chacun la [commande entière](../../apps/agent/test/stop-autonomous/early-admission.mjs) dans le domaine `P2.1z10-v1`. Les deux derniers signent des [enveloppes distinctes](../../apps/agent/test/stop-autonomous/early-authority-proof.mjs) dans le domaine `P2.1z10a-v1`. Aucun rôle n’est déduit d’un accès au compte Cloudflare.

## H1 — supervision du pilote signé

Avant correction, un essai du superviseur réel sur SQLite avec propriétaire simulé sans latence restait `RUNNING` à horloges alignées et demandait un arrêt à chacun des quatre décalages ±1 et ±10 ms. Ce n’était pas une mesure de la dérive sur Cloudflare. Le [superviseur](../../apps/agent/test/stop-autonomous/early-supervisor.mjs) ouvre désormais une pulsation P. La [veille](../../apps/agent/test/stop-autonomous/watch.mjs) du [pilote](../../apps/agent/test/stop-autonomous/early-pilot.mjs) envoie une alerte A distincte liée à P. Après synchronisation et relecture SQLite, le superviseur renvoie un reçu R. Le pilote ne retourne le triplet P/A/R qu’après relecture de la projection et confirmation durable. Le superviseur le rapproche de l’alerte, recontrôle STOP, confirme puis installe l’alarme. Aucune date ne traverse ces deux échanges. Un accusé isolé ne suffit pas.

La fenêtre de chaque côté reste strictement inférieure à deux secondes, sans dépasser les échéances antérieures. Le délai englobe les synchronisations, y compris le réarmement du superviseur. Une inspection ou une alarme en double attend seulement la courte écriture locale en cours, jamais le retour de l’autre Worker. STOP interrompt la veille et une écriture tardive ne doit pas laisser d’alarme. Les tables `early_pulse` et `early_alert` concernent des objets d’exploitation neufs, sans migration du banc historique.

### Journée signée simulée — `OFFLINE_COMPLETE`

Sur les sources de `5ffae1c`, deux Workers locaux sous workerd, R2 émulé, signataires éphémères et toutes les sorties de marché interceptées. 916 s de scénario accéléré, 1 446 alarmes du pilote, 8 652 pulsations acquittées, 1 158 lectures simulées, 1 746 requêtes moteur. Ces chiffres ne mesurent pas la disponibilité de Cloudflare pendant 24 h.

Après arrêt, un contrôle Python sur copies des quatre bases et des WAL a vérifié l’intégrité SQLite et la conservation des originaux. Les 8 652 triplets P/A/R des deux journaux concordent dans l’ordre, avec 25 956 identifiants distincts et aucune confirmation manquante. Les intervalles locaux ont été vérifiés séparément, sans comparer les dates des deux machines. Un seul défi consommé, 8 651 renouvellements `WATCH` : la première pulsation ne prolonge pas l’échéance initiale. Pilote et superviseur `COMPLETE`, sans alarme, propriétaire économique, effet en vol ni veto.

Le [recalcul indépendant](../../apps/agent/test/stop-autonomous/signed-check.py) de 10 968 événements et 10 967 accusés retrouve `FINISH` puis `RECONCILED`, les deux lecteurs concordants, **288 publications et 1 152 décisions**. Données utiles `RESULT`, `CANDIDATE`, `PUBLISH`, `BOOK` et `FINISH` identiques par clé et dans l’ordre à la [référence Node](evidence-paper-stop-autonomous-early-2026-12-28.json), empreinte `ecbd243abc8b4f2837edd1438cadf91fca38a207172ec1be8ff80f77537d4ff0`. Contrôle local, non signé par un auditeur d’exploitation ; `NOT_AUTHORIZED`.

### Contrôles reproductibles

```bash
PAPER_EARLY_CROSS_CHECK=1 pnpm --filter @dodash/agent exec vitest run \
  test/stop-autonomous/early- test/stop-autonomous/x64 test/stop-autonomous/watch.test.mjs --maxWorkers=1
PAPER_EARLY_PAIR_DAY=1 pnpm --filter @dodash/agent exec vitest run \
  test/stop-autonomous/early-pair.test.mjs -t 'signed full workerd day' --reporter=verbose
```

- **H1, liaisons et temps.** [Paire workerd](../../apps/agent/test/stop-autonomous/early-pair.test.mjs) : `signed workerd round trips with independent clocks at 0, ±1 and ±10 ms then STOP`, ainsi que les six refus et contrôles V5. [Pilote](../../apps/agent/test/stop-autonomous/early-pilot.test.mjs) : `total local age`, `frozen wall time`, `prior life`, `cold … cannot reconstruct a pending exchange`, `independent veto during …`, `pre-eviction …`. [Superviseur](../../apps/agent/test/stop-autonomous/early-supervisor.test.mjs) : `alert or ACK cannot renew the watch`, `supervisor vetoes … at the persistence boundary`, `supervisor includes durable alarm installation`, `delayed alarm installation after STOP`, `one challenge, no early arm`. Les tests distinguent 1 999 et 2 000 ms, les pertes, la substitution, le rejeu, la concurrence et les deux écritures de confirmation.
- **H2, identités.** [Neuf tests](../../apps/agent/test/stop-autonomous/early-trust.test.mjs) : `inert public template`, `only a separately supplied canonical SHA-256`, `rejects each missing role`, `role swap`, `rejects duplicate JSON`, `byte bound`, `offline CLI emits only status`, `missing paths`, `even a matching comparison leaves pinned staging at MISSING_TRUST`. Les clés éphémères des tests ne sont pas un inventaire de déploiement.
- **Isolation.** Doubles compilations hors ligne des six profils, soit douze produits vérifiés. Les quatre profils x64 (actifs et replis) correspondent à l’identique à ceux de V6-G1 à entrées égales. Les deux modules EARLY corrigés mesurent 1 050 045 et 43 476 octets avec référence fictive et sans clé. Le comparateur n’entre pas dans ces modules. Aucun de ces produits locaux n’est publiable tel quel.

### Régression

- 1 930 tests des modèles. Suite ciblée finale : 459 réussis sur 29 fichiers (dont 72 cas H1/H2), journée optionnelle exécutée séparément ci-dessus. Au premier passage, le [test historique V6-E2](../../apps/agent/test/stop-autonomous/early-race-workerd.test.mjs) a observé une alarme dépassée de 44 ms lors de sa comparaison à l’horloge de l’hôte. Les quatre cas de ce fichier passent isolément, dans la suite ciblée relancée, puis dans la suite globale. Aucun seuil modifié ; la cause exacte de cet écart ponctuel n’est pas établie.
- 17 tests Python réussis (`early-native-test`, `x64-check-test`, `early-closure-test`). `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé, deux processus Vitest : 20/20 tâches chacun. 5 321 tests Vitest réussis, 30 ignorés ; `pnpm lint` : deux avertissements CSS préexistants. Biome sur les dix fichiers du code et des tests, contrôle des liens locaux et scan des secrets réussis.

## H3 — ce qui a changé sur Cloudflare

Le 29 décembre à 15:07:20 UTC, après vérification du compte, de la version historique v7, des inventaires et de l’absence du nom, une seule création avec `cf` 1.1.0 : `dodash-paper-early-control`, classe Standard. Après création : mêmes 45 Workers et mêmes quatre compartiments antérieurs, un seul compartiment supplémentaire. Métadonnées relues identiques, domaine géré désactivé, aucun domaine personnalisé, zéro objet, zéro verrou, Sippy désactivé. Les réponses 404 spécifiques `10059` et `11015` indiquent respectivement l’absence de configuration CORS et de notifications. Seule règle de cycle de vie : abandon par défaut des envois multiparties incomplets après sept jours. Aucune règle ajoutée, aucune écriture de message, aucun déclencheur installé. Ce contrôle ne certifie pas les droits de tous les utilisateurs du compte.

Avant utilisation, contrôler les permissions effectives des émetteurs, du contrôle et de la voie STOP. Le [contrôle](../../apps/agent/test/stop-autonomous/early-control/cloudflare.config.ts) seul reçoit la liaison `MAILBOX`. Le [pilote](../../apps/agent/test/stop-autonomous/early/cloudflare.config.ts) n’y accède pas. La [boîte](../../apps/agent/test/stop-autonomous/early-mailbox.mjs) sépare les paires de versions : `QUALIFIED` ≤ 32 Kio, `CHALLENGE` 64 octets, `ARM` ≤ 256 Kio ; la présence seule de `STOP` vaut veto. Pas d’archive, prix, journal, résultat économique ou secret dans ce compartiment. Aucun test de lecture/écriture distant avec un message fictif.

## Avant V7 : liaisons et retour en veille à démontrer

**Mise à jour à 23:03 UTC.** [I1–I2 vérifiés localement et essai I3 réussi sur Cloudflare](paper-stop-autonomous-standby-2026-12-29.md) : contrôle privé inerte v1 en veille, liste Cron vide après retrait sans changement de version. Deux anciennes programmations restent à traiter séparément. Les constats ci-dessous décrivent le point de départ.

- **Amorçage.** Le [service en veille](../../apps/agent/test/stop-autonomous/dormant.mjs) n’exporte pas `EarlyService`. Le contrôle attend cet export pour `OWNER`, tandis que le propriétaire attend `ControlService` pour `WATCH`. Ne pas déployer l’un à l’aveugle. Préparer et tester d’abord un contrôle inerte privé exportant `ControlService`, sans liaison sortante, Cron ni droit de démarrer. Sur accord de publication ultérieur seulement, vérifier ce contrôle, puis le propriétaire verrouillé relié au contrôle, puis le contrôle final relié au propriétaire. Vérifier les exports et la conservation des namespaces à chaque étape ; ne qualifier que les deux versions définitives exclusives.
- **Déclencheur.** `cf workers triggers deploy --prebuilt --dry-run --mode early-control` sur les produits locaux de test affiche le Cron attendu. Sur une copie identique sauf `triggers: []`, il affiche `No targets to deploy`. Cela ne démontre ni la suppression d’une programmation existante ni la stabilité des versions. Prévoir une lecture indépendante de la liste de programmations avant, pendant et après, et comparer les identifiants, affectations à 100 %, empreintes, liaisons et image. Refuser V7 sans moyen vérifié de poser et retirer le Cron sans redéploiement. L’absence d’événement dans les logs n’est pas une preuve d’absence de Cron.
- **Repli.** Préparer une garde indépendante avant toute mutation. En cas d’écart, bloquer tout départ, arrêter et vérifier la fermeture des objets et de l’instance, retirer le déclencheur, rétablir d’abord le contrôle inerte sans dépendance au propriétaire, puis le propriétaire inerte. Vérifier l’exclusivité, l’absence d’alarme et de déclencheur, la conservation des bases et les inventaires. Ne pas écraser une publication tierce. Sur résultat incertain, inspection sans relance. Une nouvelle version invalide la qualification.
- **Décisions distinctes.** V7 requiert l’accord de qualification sur les octets définitifs. Une première confirmation indépendante au plus tard le 29 décembre à 22:00 UTC est nécessaire pour viser le 30 à minuit UTC. Dernière limite le 2 janvier 2027 à 22:00 UTC pour le 3 janvier. Aucun report manuel ni changement du 31 janvier. L’exploitation reste conditionnée à l’admission complète et à l’accord du créneau ; le [retrait](paper-stop-autonomous-retirement-2026-12-27.md) attend le remplacement rapproché sur 24 h. Dashboard et services historiques inchangés.
