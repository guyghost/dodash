# Pilote C anticipé — point de lancement du 28 décembre 2026

**Bloqué avant publication.** Pas de qualification Cloudflare, pas de créneau choisi, pas de démarrage. Aucun accès marché, ordre, achat, changement de service, de planning ou d’archive. Le [protocole EARLY](../../models/paper-stop-autonomous-early.md) a reçu l’accord pour l’exception de chevauchement avec P1.1b, l’implémentation et une qualification synthétique privée conditionnelle. L’essai distant n’a pas été consommé. Les [mesures](evidence-paper-stop-autonomous-early-2026-12-28.json) ne sont pas un dossier d’exploitation.

> **Historique P2.1z10.** Les constats et la commande à un CPU ci-dessous décrivent la version initiale. La [suite P2.1z10a](paper-stop-autonomous-handoff-2026-12-28.md) documente la remise signée et la procédure actuelle à quatre CPU. Elle ne requalifie pas l’essai ARM.

## Pourquoi ne pas déployer cette version ?

1. Le [Worker propriétaire](../../apps/agent/test/stop-autonomous/early-worker.mjs) n’accepte que la qualification fixe, l’observation, la veille et l’arrêt. Le [contrôle](../../apps/agent/test/stop-autonomous/early-control-worker.mjs) ne remet aucun dossier. L’[admission](../../apps/agent/test/stop-autonomous/early-admission.mjs) et la [session](../../apps/agent/test/stop-autonomous/early-session.mjs) existent, mais le seul appel de session hors tests unitaires passe par la [qualification synthétique](../../apps/agent/test/stop-autonomous/early-qualification.mjs). Ajouter la commande et le lecteur de marché après coup changerait les octets qualifiés. Aucun émetteur opérationnel ni circuit de remise indépendant n’a été établi.
2. Il manque la répétition complète sur le profil x64 retenu. À 1 CPU sur cet hôte ARM, le premier calcul x64 émulé n’a pas répondu dans le délai de 50 s. Sans plafond CPU, 20 étapes en 292,733 s, pour une moyenne disponible de seulement 6,25 s par étape sur 30 min, contrôle final compris. La cause mesurée est locale : ce n’est ni un échec ni une mesure de performance de Cloudflare.
3. Le 28 décembre vers 22:49 UTC, lecture seule : zéro instance active ou en démarrage sur `dodash-paper-autonomous`, une ancienne entrée `failed`. Après une indisponibilité temporaire de lecture de l’API, nouvelles vérifications à 22:52 et 23:06 UTC : `dormant.js` v7, 100 % du trafic, zéro URL annoncée. À 23:06 UTC, toujours zéro instance active ou en démarrage. La capacité du compte à 22:44 UTC n’était pas saturée ; la consommation observée sur le compte ne décrit pas ce pilote. Aucune action sur les [anciennes instances](paper-stop-autonomous-retirement-2026-12-27.md).

**Calendrier conditionnel.** Il faudrait une première qualification durable au plus tard le 29 décembre à 22:00 UTC pour viser le 30 décembre à 00:00 UTC. Dernière limite : le 2 janvier 2027 à 22:00 UTC pour viser le 3 janvier. Aucun report automatique, aucune sélection sur prix. Le 31 janvier reste inchangé. Le créneau calculé devra encore recevoir son accord propre et les dix signatures sur le dossier exact, dont les six preuves vérifiées. Pas de clé privée dans le dépôt ou dans les Workers.

## Contrôles effectués hors marché

- **V1.** [Calendrier](../../models/paper-stop-autonomous-early.test.ts) : `rounds only after the inclusive two-hour threshold including year rollover`, `blocks inclusive boundaries, malformed reservations and even a repeated holdout without fallback`, garde de `STOP_DAY`. [Acteur XState](../../models/paper-stop-autonomous-early.machine.test.ts) : `agrees with XState through owner transfer, confirmation and sealed cleanup`, `keeps vetoes stable and fences new generations against slot and proof reuse` et refus des substitutions.
- **V2.** [Admission](../../apps/agent/test/stop-autonomous/early-admission.test.mjs) : `ten mandatory signatures, six mandatory canonical proofs, pinned issuers and exact EARLY domain` ; [workerd](../../apps/agent/test/stop-autonomous/early-admission-workerd.test.mjs) : vérification unique après réouverture, avec clés de test uniquement. [Journal](../../apps/agent/test/stop-autonomous/early-journal.test.mjs) : `fixed vector only, no promotion, no replay callback, no producer authority from reopening`. [Moteur](../../apps/agent/test/stop-autonomous/early-engine.test.mjs) : `reproducible private EARLY bundle, native C, three independent processes on one socket and loss between calls`. Le [test étendu](../../apps/agent/test/stop-autonomous/early-engine-probe.mjs) a parcouru les clôtures 1 à 288 de la grille du 3 janvier, puis refusé la 289e, avec données injectées et socket Unix sur macOS. Ce n’est pas un démarrage.
- **V3 — fautes.** [Supervision](../../apps/agent/test/stop-autonomous/early-control.test.mjs) : `independent STOP interrupts an in-flight pulse; late completion cannot renew` et 288 alarmes simulées. [Propriétaire](../../apps/agent/test/stop-autonomous/early-worker.test.mjs) : doublons, perte de l’objet, stockage à 9 milliards d’octets, `no 801st native call even under pressure; teardown remains available`. [Session](../../apps/agent/test/stop-autonomous/early-session.test.mjs) : `signed EARLY renews the watch before C1 and stops on 429 without retry`. [Rejeu](../../apps/agent/test/stop-autonomous/early-audit.test.mjs) : `a divergent lagging native reply is a veto, never an attestation`.
- **V3 — construction.** Deux images Linux x64 identiques, 328 034 498 octets chacune. Deux doubles compilations finales identiques, compte fictif et heure fictive, réseau interdit lors de la compilation Worker. [Tests de configuration](../../apps/agent/test/stop-autonomous/early-stage.test.mjs) : `two reproducible private builds, isolated environment and immutable image` et refus de la dérive. Les empreintes de simulation ne sont pas transférables à une publication.
- **V3 — exécution.** Le rejeu Node seul a produit 288 publications, 1 152 décisions et six ventes synthétiques. Le [contrôle Python](../../apps/agent/test/stop-autonomous/early-check.py) a vérifié la chronologie, les comptes et les 2 797 lignes dont 2 796 accusés : `MATCH / NOT_AUTHORIZED`. La seconde base est une copie locale du même journal, pas un deuxième téléchargement. Le contrôleur ne recalcule pas les indicateurs natifs.
- **V3 — perte réelle du moteur local.** Sous workerd, transfert après C1. Jusqu’à `PUBLISH` 20 inclus, les 80 résultats, 20 calculs, 20 publications et trois carnets ont des données utiles identiques octet pour octet au rejeu Node. Puis interruption délibérée du conteneur pendant le travail suivant : 20 étapes entièrement vérifiées, révision 21 au journal, 135 appels et deux démarrages successifs. Les deux objets ont fini `FAILED`, sans alarme, propriétaire économique libéré, veto `UNCERTAIN` et conteneur supprimé. Sortie 1 attendue du banc nominal : pas de qualification partielle.
- **V3 — diagnostic ARM, échec de clôture.** Le 28 décembre, même code moteur mais image physique Linux ARM64 différente de la référence x64 du simulateur, un CPU puis quatre à partir de 22:42:56 UTC sur le conteneur alors actif. Ce n’est pas une mesure à profil constant. Dernier relevé à 1 318,073 s : 288 étapes, trois démarrages, 1 750 appels natifs (`2 × 2 + 3 × (288 × 2 + 6)` : deux voies avant transfert, trois relectures complètes ; le troisième démarrage teste STOP à vide). Les données utiles des 1 152 résultats, 288 candidats, 288 publications, six carnets et de la fin sont identiques au rejeu Node. Le journal économique est `COMPLETE`, sans veto. **Sortie 1** : objet propriétaire `FAILED`, contrôle `STOPPING`, alarmes nulles, conteneur ensuite absent. Les deux sauvegardes de chaque objet sont des captures locales du même essai. Les quatre fichiers ensemble sont refusés par Python (`INVALID_JOURNAL`), comme attendu ; un rejeu économique séparé ne suffit pas.
- **V3 — correction du banc uniquement.** Pendant la suppression, le contrôle expose provisoirement `FAILED`. Le banc libérait workerd avant confirmation et lançait une seconde suppression déjà en cours. Après l’étape 288, il relit maintenant le contrôle pendant au plus 16 s, sans dépasser les 30 min ni redemander STOP, puis exige une confirmation fraîche des deux objets. Une seule suppression par conteneur. [Test workerd](../../apps/agent/test/stop-autonomous/early-control.test.mjs) `workerd stays alive during delayed STOP; only fresh closure counts` et [test de refus](../../apps/agent/test/stop-autonomous/early-worker.test.mjs) `a failed STOP cannot restart, extend the deadline or use stale owner data`. Vérification Docker séparée sur trois conteneurs ARM successifs : arrêt immédiat puis deux après disponibilité, demandes concurrentes, aucun résidu. Aucune réécriture du diagnostic ni nouvelle répétition complète sur ce profil.
- **V4.** Non exécutée. Le retour en veille et la [sonde historique de huit lectures](paper-stop-autonomous-shared-2026-12-28.md) ne qualifient pas cette version. Ni preuve de parité numérique sur cible, ni alerte opérationnelle, ni double téléchargement distant ou suppression du Cron sans changement de version constatés pour EARLY.

## Reproduction locale

Depuis la racine : `pnpm --filter @dodash/models build`, puis `pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early-`. Contrôles globaux du 28 décembre avant correction de l’observation finale : `pnpm check` et `pnpm test --concurrency=1 --env-mode=loose` en environnement nettoyé (quatre processus Vitest) : 20/20 chacun, 1 930 tests modèles, 319 backtest, 2 400 agent réussis et 28 ignorés. `pnpm lint` : deux avertissements CSS préexistants. Après correction du banc : 72/72 tests EARLY, `pnpm check` 20/20, même résultat de lint. La répétition Docker et le contrôle Python sont distincts de cette suite. Le vérificateur a aussi refusé 18 altérations de l’état technique en mémoire.

Dans `apps/agent/test/stop-autonomous`, sous Node 22.23.3, avec la base Docker épinglée et des répertoires neufs privés :

```sh
umask 077
d=$(mktemp -d)
mkdir "$d/one" "$d/two" "$d/probe"
node - "$d" <<'JS'
(async () => {
  const { buildEarlyLinux } = await import('./linux.mjs');
  const { buildEarlyStage } = await import('./early-stage.mjs');
  const d = process.argv[2];
  const one = await buildEarlyLinux(d + '/one');
  require('node:assert/strict').deepEqual(await buildEarlyLinux(d + '/two'), one);
  console.log(await buildEarlyStage(d + '/dry', 1798506120000));
})();
JS
base=$PWD
(cd "$d/probe" && node --no-experimental-fetch "$base/early-engine-probe.mjs" "$d/one/context/server.mjs" --full-grid)
node - "$d" <<'JS'
(async () => {
  const { rehearseEarly } = await import('./early-workerd.mjs');
  console.log(await rehearseEarly(process.argv[2] + '/offline'));
})();
JS
```

Le [banc](../../apps/agent/test/stop-autonomous/early-workerd.mjs) refuse les sorties de workerd et ne publie rien ; le [pont local](../../apps/agent/test/stop-autonomous/early-linux.mjs) utilise Docker sans réseau. La construction peut consulter les métadonnées du registre de base. La commande nominale vise x64 à un CPU, pas le diagnostic ARM. Les bornes UTC restent actives, même en local. Ne pas déplacer l’horloge pour les contourner.

Après arrêt, dans chaque sous-répertoire `do/owner-AutonomousOwner` et `do/control-EarlyControl`, ignorer `metadata.sqlite`. Copier le fichier SQLite **et son WAL** éventuel dans un répertoire privé neuf, vérifier la stabilité des sources et produire une sauvegarde SQLite fermée sans fichiers annexes. Répéter séparément. Ne pas ouvrir la source en mode `immutable` en présence d’un WAL : le préfixe peut être incomplet. Vérifier avec Python ≥ 3.11 : `python3 -B early-check.py owner-a.sqlite owner-b.sqlite control-a.sqlite control-b.sqlite`. Deux fichiers seuls ne sont acceptés que pour le journal Node sans Workers. Ce test ne certifie pas la provenance des copies, les versions distantes ou l’image physique.

## Ressources et suite proposée

Selon les [tailles](https://developers.cloudflare.com/containers/platform/limits/#instance-types) et [prix](https://developers.cloudflare.com/containers/pricing/#vcpu-memory-and-disk) Cloudflare consultés le 28 décembre 2026, hors franchises et à CPU actif maximal :

| Profil | vCPU / GiB / GB disque | 30 min | 24 h |
|---|---:|---:|---:|
| `standard-2` prévu | 1 / 6 / 12 | 0,064512 USD | 3,096576 USD |
| `standard-4` proposé | 4 / 12 / 20 | 0,200520 USD | 9,624960 USD |

Le calcul est `secondes × (vCPU × 0,000020 + GiB × 0,0000025 + GB × 0,00000007)`. Ce n’est pas un devis : ajouter durées annexes, Workers, Durable Objects, écritures, stockage, registre, alertes et réseau. Voir le [budget](paper-stop-autonomous-budget-2026-12-27.md). Pas de changement de profil sur Cloudflare.

La [proposition P2.1z10a](../../models/paper-stop-autonomous-early.md) et sa [revue](../../models/paper-stop-autonomous-early.review.md) prévoient de qualifier une version capable de vérifier le dossier sans redéploiement. Valider le choix de taille et le circuit privé, identifier les émetteurs et un environnement x64 natif, puis vérifier localement la version définitive. Ne pas utiliser l’espace R2 de la recherche. Aucun accord sur ces changements n’est présumé.
