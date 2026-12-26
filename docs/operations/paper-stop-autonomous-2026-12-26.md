# P2.1z — Paper trading autonome : vérification locale

26 décembre 2026 · [Modèle](../../models/paper-stop-autonomous.md) · [Revue](../../models/paper-stop-autonomous.review.md) · [Mesures expurgées](evidence-paper-stop-autonomous-2026-12-26.json)

**Simulation uniquement.** Le pilote de 24 h et le mode continu utilisent le même moteur C. La source est synthétique et l’heure est injectée. La stratégie, les calculs Tau, le courtier paper, les écritures SQLite et les processus de supervision et de rejeu sont exécutés. Ce test ne mesure ni la rentabilité, ni la latence du marché, ni la capacité de Cloudflare à tenir la cadence.

## Résultats

| Mesure | Pilote simulé | Continu simulé |
|---|---:|---:|
| Segments UTC | 1 | 2 |
| Publications à cinq minutes | 288 | 576 |
| Décisions / requêtes de bougies | 1 152 | 2 304 |
| Lignes de bougies, raccords inclus | 3 100 | 5 404 |
| Carnets à cinq secondes, dont partagés à quinze secondes | 256, dont 88 | 256, dont 88 |
| Entrées remplies / ventes sur stop | 6 / 6 | 6 / 6 |
| Publications avec effets financiers concurrents écartés | 2 | 2 |
| Écritures / accusés de réception | 3 061 / 3 060 | 5 726 / 5 725 |
| Rejeu anticipé / rejeu à froid | `MATCH` | `MATCH` |
| État final | `COMPLETE` | `COMPLETE` |

Le premier lot contient 201 bougies par produit, puis chaque paire reprend la dernière bougie acceptée sans la normaliser. Le scénario reprend le [marché de test de STOP_DAY](../../apps/agent/scripts/paper-stop-day-engine.mjs), pas ses décisions. Le second jour prolonge le dernier cours par des bougies plates, sans second échauffement. Les deux colonnes ne sont donc pas deux observations indépendantes.

- **Deux ventes avant la clôture suivante** : SOL après C12 puis après C225. **Quatre pendant la phase de calcul** : ETH et XRP ensemble à C16 puis C229, en temps simulé. La protection publiée reste en vigueur. Les ventes priment sur les effets financiers concurrents ; la mise à jour des indicateurs reste possible si les quatre poches sont compatibles. Le carnet synthétique traverse volontairement le seuil réel de la position. Il ne prescrit ni l’entrée ni la quantité.
- **Capital** : quatre poches de 10 000 USD fictifs. Solde final 39 965,38750388014 USD, variation −34,61249611986 USD, dont 3,22861810833 USD de frais. Deux positions simultanées au maximum ; aucune position ni limite en attente à la fin. Chaque stop consomme deux niveaux au prix moyen pondéré, avec une seule commission de 6 points de base. Aucune liquidation imposée à minuit.
- **Rotation** : après C288, le rejeu anticipé et le calcul distinct depuis zéro doivent retrouver la même tête confirmée. L’archive du premier segment est créée exclusivement, synchronisée et relue. `RENEW` lie son empreinte, le livre et la racine à la suite du journal SQLite. Les quatre soldes de C288 sont ceux de C289, sans réinitialisation des frais. La fenêtre de risque UTC change, pas la dotation. Le cas d’une position encore ouverte à minuit relève des tests dédiés, pas de cette séquence à plat.
- **Reprise séparée** : interruption après C12 avec SOL ouvert, recalcul depuis zéro avant changement de propriétaire, reprise à C13, puis `STOP` après C16. 128 carnets, dont 44 partagés, trois ventes et une publication avec effets concurrents rejetés. Cette session reste arrêtée, sans verdict de journée complète.

## Contrôles et incidents

Une première exécution a été arrêtée à C12 (`MISMATCH`) : le vérificateur restreint ne pouvait pas créer les quatre threads Tau. L’autorisation des threads a été ajoutée au processus de rejeu, sans droit d’écriture. Le premier démarrage continu avec l’API fetch désactivée s’est arrêté avant C1 (`INCOMPLETE`) : Node désactivait aussi `Response`. La source injectée fournit désormais directement un flux de `Blob`. Les deux journaux incomplets ont été refusés, pas repris ni convertis en succès. Les simulations suivantes ont utilisé des fichiers neufs.

Le vérificateur indépendant commence par C1–C12 et poursuit par préfixes. Après `FINISH`, il fige et relit le journal, y compris les accusés de réception. Un second processus recalcule tout depuis zéro après fermeture du moteur producteur. `RECONCILED` exige deux résultats identiques, une double lecture stable et une dernière vérification de supervision. La ligne terminale ne reçoit pas d’accusé supplémentaire. `report` contrôle les preuves déjà enregistrées, les comptes et les archives ; ce n’est pas un troisième calcul de stratégie.

Le [contrôle Python](../analysis/paper-stop-autonomous-verify.py) ouvre SQLite en lecture seule et vérifie séparément les chaînes des écritures et accusés, la grille de carnets, les tentatives, les ventes, les deux niveaux de prix, les frais, les soldes et les ouvertures UTC. Écart maximal admis : 10⁻⁹ USD. Il vérifie uniquement ces deux scénarios connus, pas une session de marché arbitraire. Il refuse aussi une copie dont l’accusé de la première vente est supprimé.

## Reproduction hors réseau

Depuis la racine, avec les dépendances installées et les paquets construits (Node 22.23.3 lors de la mesure). Répertoire privé, chemins neufs ; plusieurs minutes de calcul par simulation. Ne pas publier les bases ni les archives.

```sh
umask 077
d=$(mktemp -d)
cli=apps/agent/scripts/paper-stop-autonomous.mjs
watch=apps/agent/scripts/paper-stop-autonomous-watch.mjs
node --no-experimental-fetch "$cli" prepare || test "$?" -eq 2
node --no-experimental-fetch "$cli" simulate "$d/day.sqlite"
node --no-experimental-fetch "$cli" simulate-continuous "$d/continuous.sqlite"
for f in "$d/day.sqlite" "$d/continuous.sqlite"; do
  node --no-experimental-fetch "$cli" report "$f"
  python3 -B docs/analysis/paper-stop-autonomous-verify.py "$f"
done
```

Pendant une simulation, `node "$cli" snapshot "$f"` donne la dernière projection durable (révision, échéances, expositions et compteurs), pas une preuve de vie. `node "$watch" inspect "$f"` utilise l’heure de l’hôte et retourne `UNAVAILABLE` si elle précède la dernière heure fictive. Le superviseur de simulation reçoit l’heure injectée explicitement. Pour arrêter depuis un autre processus : `node "$watch" stop "$f"`. Un arrêt est définitif. `node "$cli" resume "$f"` n’est prévu qu’après interruption non terminale, à un point confirmé, sans tentative ni calcul incertain et avant l’échéance suivante. Un `STOP`, une réponse 429 ou une perte de preuve ne donnent jamais droit à un nouveau départ.

## Vérification par exigence

- **V1** — [Parité XState sur 288 publications](../../models/paper-stop-autonomous.machine.test.ts), [admission et calendriers exclusifs](../../models/paper-stop-autonomous-admission.test.ts), [signatures, identité des émetteurs et usage unique](../../apps/agent/scripts/paper-stop-autonomous-admission.test.mjs), [bail et absence de promotion automatique](../../models/paper-stop-autonomous.test.ts).
- **V2** — [Grille, raccord brut, départs, 429 et budgets](../../apps/agent/scripts/paper-stop-autonomous-market.test.mjs), [priorité, profondeur et identité des positions](../../models/paper-stop-autonomous-market.test.ts), [moteur C, réservations, risque et paire à minuit](../../apps/agent/scripts/paper-stop-autonomous-engine.test.mjs), [usage unique et gardes historiques](../../packages/backtest/test/autonomous-replay.test.ts). Journées intégrales : commandes et contrôle décimal ci-dessus.
- **V3** — [SQLite, concurrence, confirmations, corruption, double export et refus de renouvellement](../../apps/agent/scripts/paper-stop-autonomous-store.test.mjs), [processus indépendant, alerte et STOP](../../apps/agent/scripts/paper-stop-autonomous-watch.test.mjs), [reprise, annulation et refus de faux succès](../../apps/agent/scripts/paper-stop-autonomous.test.mjs).
- **V4** — [Identité, échéance, arrêt et résultat tardif](../../models/paper-stop-autonomous-replay.test.ts), [parité de l’acteur](../../models/paper-stop-autonomous-replay.machine.test.ts), [C1–C14, accusé perdu, trou, vente omise et refus du préfixe arrêté à PUBLISH](../../apps/agent/scripts/paper-stop-autonomous-replay.test.mjs). Le cas court est injecté ; ce n’est pas une nouvelle exécution distante.

Contrôles du dépôt : 20/20 tâches pour `pnpm check` et `pnpm test --concurrency=1`. 1 764 tests des modèles, 319 du backtest et 1 796 de l’agent réussis (dont 103 ciblés sur l’autonomie) ; 27 tests de l’agent ignorés. `pnpm lint` : deux avertissements CSS préexistants, aucune erreur.

## Ce qui bloque le lancement

`prepare` renvoie `DISABLED`, `NOT_AUTHORIZED`, `UNVERIFIED` (code de sortie 2). Aucun accès public au marché, ordre réel, déploiement, Cron ou armement dans cette phase. Le connecteur demande un transport injecté ; la CLI n’expose pas de commande `ARM`. L’absence de fetch n’est pas une isolation réseau de l’hôte.

1. [L’essai Cloudflare précédent](paper-stop-market-clock-remote-2026-12-26.md) a expiré. **Mise à jour du 26 décembre, après la simulation :** le [nouvel essai privé P2.1y2](paper-stop-market-clock-remote-checkpoint-2026-12-26.md) a obtenu `MATCH` sur le scénario synthétique. La CLI `prepare` n’importe pas cette preuve : elle appelle le modèle sans manifeste ni attestations. Il reste à lier la preuve vérifiée au dossier privé du pilote, sans changer le résultat historique ni forcer l’admission.
2. Avant un pilote, vérifier sur la cible l’artefact, la parité numérique, la supervision et l’alerte, le STOP durable, le budget partagé réseau et coûts, et obtenir l’approbation humaine. Les six attestations doivent être liées au même manifeste. Le 31 janvier 2027 reste une option exclusive avec `STOP_DAY`, pas une réservation.
3. Le continu exige un pilote rapproché, une nouvelle autorisation et un nouveau manifeste. Le 11 mars 2027 est une borne inférieure. La rotation locale conserve le préfixe SQLite et archive le segment ; elle ne prouve ni une rétention illimitée ni la tenue des délais sous charge. Aucun service 24 h/24 n’est actif.
