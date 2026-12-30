# Pilote C — neuf vérificateurs privés, 30 décembre 2026

**Portée : diagnostic uniquement.** Ces services comparent les données d’un appelant. Ils ne lisent pas les justificatifs réels et ne signent rien. Une réponse `CONSISTENT` ne prouve ni la provenance, ni la fraîcheur, ni l’indépendance des relevés. `CONSISTENT` et `BLOCKED` retournent tous les deux `authorization: "NOT_AUTHORIZED"`. Les acteurs du pilote ne consomment pas ces réponses.

## L1–L2 — produits vérifiés localement

[Modèle](../../models/paper-stop-autonomous-early.md) et [revue](../../models/paper-stop-autonomous-early.review.md) approuvés pour cette implémentation. `VerifierService.inspect(bytes)` reçoit une seule enveloppe JSON canonique UTF-8 d’au plus 64 Kio, domaine `P2.1z10l-v1`. Le rôle est fixé à la compilation. `asOf` est l’heure fournie pour la photographie, pas une lecture d’horloge du service. Le [modèle pur](../../models/paper-stop-autonomous-verifier.ts) compare une projection fermée par rôle. Le [port](../../apps/agent/test/stop-autonomous/early-verifier-port.mjs) ne retourne que le rôle, le résultat et l’absence d’autorisation.

| Contrôle | Vérification |
|---|---|
| `L1_ROLES` | [20 tests du modèle](../../models/paper-stop-autonomous-verifier.test.ts) : neuf cas nominaux, contradictions propres à chaque rôle, retraits et ajouts de champs, identités croisées, rôles humains, dates, réservations, supervision et budget. |
| `L2_RPC` | [15 tests du port](../../apps/agent/test/stop-autonomous/early-verifier-port.test.mjs) et [liaisons nommées sous workerd](../../apps/agent/test/stop-autonomous/early-verifier-workerd.test.mjs) : refus des entrées ambiguës ou excessives, des autres rôles et des méthodes de commande. HTTP 403 vide, aucune sortie réseau observée. |
| `L2_BUILD` | [Sélection et double construction](../../apps/agent/test/stop-autonomous/early-verifier-stage.test.mjs) : noms et rôles fixes, refus des fichiers inattendus, liens symboliques, changements de code, d’export, de profil et de capacités. [Graphe autorisé](../../apps/agent/test/stop-autonomous/early-verifier-bundle.mjs) sans générateur de test ni collecteur K. |
| `L3_SCOPE` | [Profils fermés](../../apps/agent/test/stop-autonomous/early-verifier-workerd.test.mjs) : seuls les neuf couples prévus, aucun rôle humain, paramètre d’image ou de confiance. Contrôle opérateur hors dépôt : rejet de collision, référence entrante, dérive d’inventaire, exposition ou liaison supplémentaire. |
| `L3_SEQUENCE` | Procédure opérateur hors dépôt : refus de cible étrangère, ordre incorrect, absence d’exclusivité, double envoi, témoins ambigus, version non exclusive. Simulation sans processus externe d’une interruption au 1er, 2e ou 8e envoi : respectivement 0, 1 ou 7 confirmations conservées, aucune suite ni relance. Cas complet : 9 confirmations, relance refusée. |

**Produits préparés.** Deux constructions à blanc par rôle, 18 simulations précompilées sans provisionnement, puis [relecture dans un autre processus](../../apps/agent/test/stop-autonomous/early-verifier-stage.mjs) : octets identiques pour chaque paire. Les neuf modules destinés à la publication ont aussi été chargés tels quels sous `workerd` avec un appelant local : 9 concordances sur leur propre jeu fictif, 72 refus croisés, 18 refus HTTP et zéro sortie réseau. Aucun appelant de test dans les produits. Les six profils historiques et les contextes natifs correspondent octet pour octet au [témoin K](paper-stop-autonomous-handoff-2026-12-30.md), empreinte des trois lignes `eb2b05c03b1dfa408d6471d84d654a20649fb1e78410f1170472ba3f053e6a03`.

Pour rejouer les contrôles ciblés **sans publication**, Node 22.23.3 et pnpm 11.23.0 :

```bash
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-verifier
PAPER_EARLY_CROSS_CHECK=1 pnpm --filter @dodash/agent exec vitest run \
  test/stop-autonomous/early-verifier test/stop-autonomous/early-handoff \
  test/stop-autonomous/early-stage.test.mjs test/stop-autonomous/x64-stage.test.mjs \
  test/stop-autonomous/early-standby.test.mjs --maxWorkers=2
```

Les 118 tests ciblés côté agent incluent les vérifications optionnelles de construction et les régressions de remise et de veille. Les inventaires, données d’authentification, identifiants de versions et journaux d’opération ne sont pas publiés.

## L3_REMOTE — périmètre et méthode

[Installation ponctuelle](../../models/paper-stop-autonomous-release.md) et [revue](../../models/paper-stop-autonomous-release.review.md), accord explicite sur neuf créations privées sous exclusivité, pas de remplacement. `cf` 1.1.0 et Wrangler 4.173.1, même compte. À 13:01:46 UTC, inventaire en lecture seule : 46 Workers, aucun des neuf noms ni référence à ces noms, 23 espaces Durable Objects, six applications, boîte dédiée vide et privée. Les [quatre déploiements historiques](paper-stop-autonomous-cron-2026-12-30.md) sont inchangés.

Par cible : relire l’inventaire juste avant l’unique création, comparer la version et le module servis aux octets vérifiés, contrôler l’exposition et les liaisons puis relire le déploiement. La comparaison Wrangler en simulation seule oppose une liste Cron explicitement vide à une contre-épreuve avec un horaire, une route et un domaine `.invalid`. Cette seconde lecture force la consultation des routes et domaines même si la première configuration n’en déclare pas. Aucune installation des témoins. Le contrôle des paramètres distants ne remplace pas un appel RPC distant : celui-ci nécessiterait d’ajouter un appelant, hors autorisation.

### Résultat : 9/9 vérifiés à 13:13:20 UTC

Une création par nom, sans forçage ni provisionnement automatique. Préfixe `dodash-paper-verify-`. Chaque ligne a passé deux lectures : une seule version v1 à 100 %, module JavaScript identique à la préparation, seul export métier `VerifierService`, aucun déclencheur, URL active, aperçu, route, domaine, journalisation applicative, secret, liaison ou référence entrante observée. Le contrôle porte sur le plan de gestion, pas sur la propagation mondiale. Les heures sont en UTC, empreintes SHA-256 du code abrégées.

| Rôle | Suffixe | Création → confirmation | Seconde lecture | Version | Empreinte |
|---|---|---|---|---|---|
| `COMMAND` | `command` | 13:09:57 → 13:10:17 | 13:12:39 | v1 | `dbd12370bec19410` |
| `REMOTE` | `remote` | 13:10:23 → 13:10:35 | 13:12:44 | v1 | `ca9ff094dfad00b0` |
| `CALENDAR` | `calendar` | 13:10:41 → 13:10:53 | 13:12:48 | v1 | `bc53778d364da5c4` |
| `PILOT` | `pilot` | 13:10:58 → 13:11:10 | 13:12:53 | v1 | `f31332aedf73e2cc` |
| `ARTIFACT` | `artifact` | 13:11:16 → 13:11:27 | 13:12:58 | v1 | `6e3a93ab0475a0fb` |
| `NUMERIC_PARITY` | `numeric-parity` | 13:11:32 → 13:11:43 | 13:13:03 | v1 | `30900081d7cef181` |
| `WATCH` | `watch` | 13:11:48 → 13:11:59 | 13:13:07 | v1 | `d43129e5489c6b05` |
| `BUDGET` | `budget` | 13:12:04 → 13:12:15 | 13:13:12 | v1 | `3c9fb7e11563a011` |
| `OBSERVER` | `observer` | 13:12:20 → 13:12:31 | 13:13:17 | v1 | `e822505adca44c0b` |

SHA-256 des neuf modules concaténés dans cet ordre, sans séparateur (264 224 octets) : `972308a2a6aaa2fb6d05e15a7fded5d85d9fb0829d6274fda767b76d1208806c`. Comparaison de 13:09:52 à 13:13:20 : 46 → 55 Workers, seules les neuf créations attendues. Métadonnées des 46 autres Workers, quatre déploiements historiques, 23 espaces et six applications inchangés. Boîte R2 toujours vide et privée. Accord ponctuel consommé ; conserver les neuf services privés sans appelant. Aucune reprise, mise à jour ou suppression implicite.

**Régression sur `8588d3e`.** `pnpm check` et `pnpm test --concurrency=1` : 20 tâches réussies sur 20 chacun. Vitest : 5 446 réussis, 32 ignorés, dont le contrôle optionnel de double construction exécuté séparément. `pnpm lint` : deux avertissements CSS préexistants. Biome ciblé et scan des secrets réussis. Audit des dépendances : quatre alertes faibles, 23 modérées, aucune élevée ou critique.

## Exploitation toujours bloquée

Il faut encore [désigner les détenteurs](paper-stop-autonomous-issuers-2026-12-30.md), authentifier les associations de rôles et prouver la séparation effective des accès aux justificatifs, de l’administration, de la signature et de l’arrêt indépendant. Aucune clé, attribution IAM, permission R2 ou liaison au pilote dans ce lot. La qualification V7 des versions définitives et le départ du pilote restent deux décisions distinctes. Ni marché, ni modification du dashboard, ni [retrait d’ancienne instance](paper-stop-autonomous-retirement-2026-12-27.md).
