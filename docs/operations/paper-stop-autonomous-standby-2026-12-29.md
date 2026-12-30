# Pilote C — contrôle privé en veille et retrait Cron vérifié sur Cloudflare

**29 décembre 2026, 23:03 UTC — I3 `VERIFIED`.** Un seul Worker privé inerte `dodash-paper-autonomous-control`, v1 exclusive, deux namespaces SQLite vides. Un seul aller-retour Cron, sans changement de déploiement ni de version. Autorisation [I1–I2](../../models/paper-stop-autonomous-early.md) et [I3](../../models/paper-stop-autonomous-release.md) consommée. **Pas de lancement paper connecté au marché**, de message de contrôle, de changement des services historiques ou de retrait d’instance. L’accord ne couvre pas V7.

**Suite du 30 décembre à 11:02 UTC.** [Les deux programmations historiques ont été retirées](paper-stop-autonomous-cron-2026-12-30.md) sur accord distinct. Les relevés ci-dessous décrivent le 29 décembre.

## État distant et deux déclencheurs historiques

À 22:54 UTC : 45 Workers, six applications, 21 namespaces, propriétaire historique v7 inchangé, contrôle absent. À 22:55 UTC, session Wrangler expirée. Après reconnexion par le titulaire, concordance du compte actif Wrangler et `cf` constatée à 22:56 UTC puis revérifiée avant création, avant modification des déclencheurs et après clôture. Aucune copie de jeton entre CLI. Une session valide ne vaut pas autorisation de signature.

Les comparaisons distantes avec témoins contradictoires, répétées après l’essai, détectent deux programmations annuelles résiduelles. Les anciens modules de veille n’ont pas de gestionnaire planifié ; cela ne supprime pas la programmation. **Aucune modification de ces services** dans I3.

| Worker | Liste observée avant et après I3 | Origine concordante |
|---|---|---|
| `dodash-paper-autonomous` | `14 19 28 12 *` | [Sonde du 28 décembre](paper-stop-autonomous-shared-2026-12-28.md) |
| `dodash-paper-early-x64-control` | `45 13 29 12 *` | [Qualification du 29 décembre](paper-stop-autonomous-x64-receipts-2026-12-29.md) |
| `dodash-paper-early-x64` | vide | Propriétaire du banc |

Avant V7, traiter les deux listes sous autorisation séparée, après contrôle des versions, de la propriété de chaque Cron et de l’absence de concurrence. Ne pas supprimer de Worker, d’application ou de données. Le résultat synthétique V6 ne prouve pas l’absence de Cron sur le banc.

## I1 — ce qui doit venir des émetteurs

Les [douze rôles](paper-stop-autonomous-supervision-2026-12-29.md#à-fournir-avant-la-compilation-dexploitation) restent à établir. Pour chacun : identifier le détenteur, confirmer indépendamment son rôle, son identifiant et sa clé publique Ed25519. Obtenir l’empreinte canonique de l’ensemble par un autre canal authentifié. Ne pas produire les douze clés dans le pilote ou confondre l’accès Cloudflare avec l’autorité d’un émetteur.

- [Préparation](../../apps/agent/test/stop-autonomous/early-stage.mjs) : `buildEarlyStage(parent, probeAt, pinned, inventoryBytes, trustReference)` exige les octets du fichier public et l’empreinte indépendante avant de créer le répertoire. L’ancien objet seul ne suffit plus. Le [comparateur](../../apps/agent/test/stop-autonomous/early-trust.mjs) conserve sa sortie `NOT_AUTHORIZED`. Le diagnostic à deux arguments n’a ni compte réel ni identités. N’utiliser ni les configurations brutes ni un appel direct du compilateur comme preuve de préparation.
- `AUDITOR` doit vérifier les deux versions finales, le profil, l’image, les deux exports successifs de chaque objet, les résultats, la fermeture et le retrait effectif du déclencheur avant l’attestation de qualification. `OBSERVER` doit ensuite vérifier la disponibilité et les justificatifs pour le défi courant. Les [octets à vérifier](../../apps/agent/test/stop-autonomous/early-authority-proof.mjs) sont l’UTF-8 du JSON canonique de `["P2.1z10a-v1", rôle, émetteur, corps]`, avec le corps structuré de chaque attestation.
- Les [dix autres émetteurs](../../apps/agent/test/stop-autonomous/early-admission.mjs) vérifient chacun la commande complète, dont les six reçus liés aux preuves du défi. Le message est l’UTF-8 de `JSON.stringify(["P2.1z10-v1", rôle, émetteur, commande])`, où `commande` est **la chaîne canonique**, pas un objet réencodé. Les décisions et signatures restent externes. Aucun essai de fabrication d’une autorité opérationnelle.

## I2 — contrôle inerte

Le [module](../../apps/agent/test/stop-autonomous/early-control-rest.mjs) exporte `ControlService` sans dépendance au propriétaire. Il refuse HTTP (403), n’acquitte aucun RPC de veille et abandonne immédiatement tout événement planifié avec `noRetry`. [Configuration](../../apps/agent/test/stop-autonomous/early-control-rest/cloudflare.config.ts) : zéro déclencheur, URL publique, aperçu, liaison R2 ou conteneur. Deux classes SQLite locales uniquement. Le contrôle n’est pas le superviseur d’exploitation.

Deux compilations privées avec `cf` 1.1.0 et Wrangler 4.173.1, puis deux simulations `--prebuilt --dry-run` : trois fichiers de sortie identiques et inchangés par simulation. Module de 992 octets, SHA-256 `48217ab6911347ec3ef6a3b188b3a75a37c95be6d53461119d2ce6c3d5b158bd`, configuration et conteneur nul `5ce1faec4b830ea39a2bce71b65b81f0fc43a0ee1f18019cd8513ec81c81fabb`. Le [préparateur](../../apps/agent/test/stop-autonomous/early-standby.mjs) vérifie les sorties après la deuxième compilation et place les configurations Cron hors des deux produits.

## I3 — distinction entre simulation et preuve distante

`wrangler triggers deploy --dry-run` seul : champ omis → aucune cible, `triggers.crons: []` → `schedule: remove all`, singleton → `schedule: 17 4 19 6 *`. L’horaire de juin ne doit jamais être atteint. Ces résultats ne prouvent pas un retrait à distance.

### I3 sur cible — essai unique terminé, ne pas rejouer

| UTC le 29 décembre | Constat |
|---|---|
| 23:01:22 | Garde de retrait indépendante active. Compte, inventaires, absence du nom et des espaces, produits figés et témoins vérifiés avant création. |
| 23:01:46 | Déploiement de la seule v1 inerte. À 23:02:06 puis 23:02:31 : liste vide et deux namespaces sans objet. |
| 23:02:31,791 → 23:02:34,964 | Une demande de pose et retour de la CLI. À 23:02:40 et 23:02:46 : exactement `17 4 19 6 *`. |
| 23:02:46,630 → 23:02:50,177 | Une demande de retrait explicite avec `crons: []` et retour de la CLI. 18,386 s entre le début de la pose et le retour du retrait, pas une mesure de propagation. |
| 23:02:55 puis 23:03:10 | Liste vide confirmée deux fois. Garde terminée sans intervention. |
| 23:03:41 → 23:03:50 | Inventaires et vérification supplémentaire : liste toujours vide à 23:03:46, anciennes listes inchangées. |

**Méthode.** À chaque étape, `wrangler triggers deploy --dry-run --show-diff --config <configuration>` avec deux listes explicites. Une comparaison correspond et l’autre montre exactement l’ajout ou la suppression attendue. Une liste omise peut reprendre la programmation distante ; un code de sortie nul seul ne prouve rien. La commande Wrangler est expérimentale et réapplique `workers_dev: false` et `preview_urls: false` lors de la mutation. Les deux écritures ont été limitées au nouveau contrôle. Ce test prouve l’état du plan de contrôle, pas la propagation mondiale ou l’exécution d’un réveil.

**Contrôles croisés.** Déploiement exclusif v1 à 100 % relu de part et d’autre des comparaisons. Même identifiant de déploiement, même réponse de version, module téléchargé identique octet par octet, exports et deux liaisons locales vérifiés, aucune URL annoncée, domaine référencé ou liaison de service, accès public et aperçus désactivés. Deux namespaces SQLite distincts, sans objet listé. Inventaires finaux : 46 Workers, 23 namespaces, six applications, aucune autre différence de configuration constatée. Compartiment R2 dédié toujours vide, domaine géré désactivé et aucun domaine personnalisé. Aucune image déployée. Le contrôle doit rester en veille. Les versions définitives devront être contrôlées séparément.

## Vérification locale

```bash
PAPER_EARLY_CROSS_CHECK=1 pnpm --filter @dodash/agent exec vitest run \
  test/stop-autonomous/early- test/stop-autonomous/x64 test/stop-autonomous/watch.test.mjs --maxWorkers=1
```

- **I1** : [inventaire](../../apps/agent/test/stop-autonomous/early-trust.test.mjs), `verification snapshots bytes`, `staging and H2 share strict decoding` ; [préparation](../../apps/agent/test/stop-autonomous/early-stage.test.mjs), `pinned staging refuses`, `both owners use one verified snapshot`, `rejects replacement of the first …` (deux cas). Double compilation supplémentaire avec compte fictif et clés éphémères : mêmes modules et contrôle, configuration du propriétaire distincte. Six profils EARLY/x64 recompilés deux fois avec les entrées de H : mêmes empreintes.
- **I2** : [configuration](../../apps/agent/test/stop-autonomous/early-control-rest-config.test.mjs), `standalone private standby` et `no active, implicit or alternate` ; [workerd](../../apps/agent/test/stop-autonomous/early-control-rest-workerd.test.mjs), `unbundled standby rejects private RPC and HTTP` : aucune sortie ni objet créé par le Cron, schémas SQLite vides après sollicitations directes.
- **I2/I3 local** : [tests de sortie](../../apps/agent/test/stop-autonomous/early-standby.test.mjs), `fixed private target` et `both real dry builds match` : refus des substitutions et des fichiers étrangers, distinction entre omission et retrait.
- 1 930 tests modèles, 17 Python, 470 réussis sur 32 fichiers ciblés (journée optionnelle non relancée). `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé : 20/20 tâches chacun, 5 331 tests Vitest réussis, 31 ignorés. Biome ciblé sur 11 fichiers et scan des secrets réussis. Lint : deux avertissements préexistants. Audit de production : 4 vulnérabilités faibles et 21 modérées signalées, aucune haute ou critique.

Le [planificateur](../../models/paper-stop-autonomous-early.ts) confirme que la borne du 29 décembre à 22:00 UTC est passée. Pour viser le 31 décembre à 00:00 UTC, la première qualification définitive indépendante devrait intervenir au plus tard le 30 décembre à 22:00 UTC, sans conflit de réservation. Dernière borne le 2 janvier à 22:00 UTC pour le 3 janvier 2027. Ni sélection manuelle, ni réservation, ni modification du 31 janvier. L’[ancien service](paper-stop-autonomous-retirement-2026-12-27.md) reste en place jusqu’à démonstration du remplacement.