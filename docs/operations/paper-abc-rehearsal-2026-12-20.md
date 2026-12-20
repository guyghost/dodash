# P1.9c — Répétition du démarrage A/B/C, 20 décembre 2026

**Simulation locale uniquement.** [Modèle](../../models/paper-abc-activation.md) · [Revue](../../models/paper-abc-activation.review.md) · [État des preuves de la cible](paper-abc-activation-2026-12-20.md).

Le contrôleur XState travaille sur `LOCAL-ABC-20270202-v1`. Les six reçus sont fabriqués en mémoire pour la répétition. Le marqueur local écarte une copie JSON, il n’authentifie pas un opérateur. Les commandes humaines, l’horloge et les réponses marché sont simulées. Aucune URL de courtage, clé de trading, tâche permanente, écriture dans la campagne ou nouvelle demande Hyperliquid. Le pilote hors ligne et le journal synthétique n’acquièrent pas la capacité de démarrer C3.

## Reproduire depuis la racine

Sur Node 22.23.3 avec dépendances compilées, dont les indicateurs Prolog :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-abc-activation paper-abc-pilot paper-abc-continuous
pnpm --filter @dodash/agent test:abc-activation
pnpm --filter @dodash/agent test:abc-pilot
pnpm --filter @dodash/agent test:abc-watch
```

Les 36 tests agent de `test:abc-activation` utilisent des bases SQLite temporaires. Les réveils rapides emploient des références synthétiques ; le test d’intégration du contrôleur recalcule Tau sur trois clôtures. Les tests ne laissent pas un portefeuille ouvert sur disque.

## Contrôles vérifiés

- **V1 — [Reçus](../../models/paper-abc-activation.proofs.test.ts) et [machine](../../models/paper-abc-activation.machine.test.ts).** Un reçu par exigence ; l’approbation lie les cinq autres. `PREPARE` n’amorce aucun calcul économique. Relecture à la commande puis dans la transaction. Refus des changements d’identité, des expirations, du mode réel, du rejeu d’une ancienne approbation et d’une horloge régressive.
- **V2 — [Stockage](../../apps/agent/test/abc-activation/storage.test.ts).** Transaction `BEGIN IMMEDIATE`, trois livres ou zéro. Une seconde commande ne réinitialise rien. Après perte de l’accusé de création, relire le marqueur, le manifeste, le dossier et les trois livres initiaux. Ne pas réessayer l’écriture. Arrêt avant initialisation, au cours de celle-ci ou après progression. Un RESET exige une intervention simulée et ne supprime ni arrêt ni marqueur d’usage.
- **V3 — [Économie](../../apps/agent/test/abc-activation/economy.test.ts).** Trois clôtures après réouverture SQLite, 36 décisions et 20 opérations simulées cumulées. Empreintes des décisions et des livres comparées à V1, y compris après perte d’un accusé économique. Réservations, règlements, positions, frais et résultats contrôlés. Refus d’un raccord révisé et du passage à +15 min pendant le calcul. Une fixture distincte au lot 8 063 vérifie le dernier lot et l’absence de liquidation forcée des cinq positions ouvertes ; ce n’est pas un rejeu intégral de 8 064 lots.
- **V3 — [Intégration et surveillance](../../apps/agent/test/abc-activation/rehearsal.test.ts).** Le contrôleur à froid reçoit le dossier scellé attendu et doit relire les preuves SQLite avant un nouveau TICK. Une connexion en lecture seule surveille les métadonnées ; le journal d’incidents est séparé. Un retard à cinq minutes, une seule ouverture malgré le redémarrage du surveillant, puis résolution après progression durable. STOP préserve la dernière valorisation. `activationMetrics` refuse un historique incomplet ou des révisions différentes. Les frais sont déjà inclus dans le net, sans clôture artificielle.
- **V4 — [Pilote hors ligne](../../models/paper-abc-pilot.machine.test.ts) et [coordinateur synthétique](../../models/paper-abc-continuous.test.ts).** `ARM` reste refusé. `node apps/agent/scripts/prepare-abc-pilot.mjs` reste bloqué (`MISSING_EVIDENCE`, sortie 2). Aucun déploiement.

Cette répétition ne délivre pas les six attestations de la cible : manifeste et binaire, parité numérique exacte, surveillance, arrêt privé, budget et autorisation humaine. Rien n’est programmé pour février.
