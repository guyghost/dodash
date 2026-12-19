# P0 — Contrôle local du 19 décembre 2026

Périmètre : [archive du 10 au 13 décembre](evidence-paper-2026-12-13/), agent `btc-usd--multi`. Ce n’est pas une nouvelle capture du portefeuille. [Contrat](../../models/paper-execution-audit.md) et [revue](../../models/paper-execution-audit.review.md).

## Reproduire depuis la racine

```sh
pnpm --filter @dodash/models build
node apps/agent/scripts/paper-execution-audit.mjs --archive docs/analysis/evidence-paper-2026-12-13 > /tmp/paper-audit.json
```

Le script lit uniquement des fichiers. Il écrit le rapport JSON sur la sortie standard. Une entrée invalide termine le processus avec le code 1 et `INVALID_EXPORT` ; relancer avec un export corrigé. Les identifiants `decision-N` et `observed-N` sont locaux à cette archive, comme dans `verify.mjs`, et ne permettent pas de joindre les logs de déploiement.

## Résultats

- 56 confirmations dont 19 au marché hors comparaison. Les 37 limites ont été confirmées avant la clôture suivante. Sur les 28 ouvertures, 26 ont touché la limite mais pas à l’heure de règlement attendue ; 2 auraient expiré. Pour les 9 sorties, l’archive ne prouve pas le stop immédiatement antérieur : verdict incomplet, même si le contact est observable.
- Trois non-contacts : `observed-37` (vente XRP), `observed-43` (achat XRP, stop inconnu) et `observed-52` (achat SOL). Le drapeau `firstDivergence` marque le premier écart par agent/session/produit. Les observations suivantes ne décrivent pas une trajectoire corrigée.
- 28 réductions, 9 gagnantes, −30,01 USD nets, dont 9,96 USD de frais déjà comptabilisés. Les variations d’équité des quatre produits concordent au centime avec le réalisé. Le [vérificateur indépendant](evidence-paper-2026-12-13/verify.mjs) retrouve les mêmes montants et non-contacts.
- Attribution prouvée par cycle : **0/56** (0 sur 37 265,45 USD de notionnel). L’archive contient un inventaire des déploiements, pas la correspondance cycle/version. `UNKNOWN_VERSION` ne désigne pas une version homogène. Ne pas assimiler `RECONCILED` à une validation de stratégie ou de parité.

## Autre export

`node apps/agent/scripts/paper-execution-audit.mjs fichier.json` accepte `{ executions, cycles, versions?, bounds? }`. Voir les types [ExecutionEvidence et AuditEvidence](../../models/paper-execution-audit.ts) et le [schéma de lecture](../../apps/agent/scripts/paper-execution-audit.mjs). Heures en ms UTC ou ISO 8601 avec `Z`. Utiliser `[]` pour le diagnostic non demandé.

- `executions` : une intention et ses preuves par ligne. `priorStop: null` signifie absence prouvée ; omettre ce champ si inconnu. `observed.executedAt` est l’heure effective, pas la fin du cycle.
- `cycles` : ordre chronologique, y compris `fill: null` aux frontières de version ; fournir la quantité signée après exécution et le réalisé persistant, pas une estimation à partir des frais. Changer de session après un reset.
- `versions` : jointure exacte `agent/session/productId/cycleId`, `worker: "dodash-paper-agent"` et `version` Cloudflare. Ne pas utiliser le SHA courant. Les identifiants inconnus ou contradictoires ne contribuent pas à la couverture attribuée.
- `bounds` : une paire de valorisations par produit et segment, indexée par `firstCycleId`. Déclarer `COMPLETE` uniquement pour un historique exhaustif, sinon `TRUNCATED`, `GAP` ou `RESET`. Ne pas agréger des variations d’équité sur des fenêtres désynchronisées.

## Vérification

Les tests [du modèle](../../models/paper-execution-audit.test.ts) portent les préfixes V1 (contacts, type et horloge), V2 (preuves, échéance, stops), V3 (versions et doublons), V4 (positions et métriques), V5 (bornes et rapprochement). Les [tests du script](../../apps/agent/scripts/paper-execution-audit.test.mjs) complètent V1 et V5 sur l’archive et l’export invalide.
