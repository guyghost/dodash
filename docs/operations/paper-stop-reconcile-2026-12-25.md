# P2.1n — Règlement du stop SOL et reprise locale de C

25 décembre 2026 · [Modèle](../../models/paper-stop-reconcile.md) · [Revue](../../models/paper-stop-reconcile.review.md) · [Résultats et empreintes](evidence-paper-stop-reconcile-2026-12-25.json)

**Deux répétitions identiques.** Le règlement simulé remplace la clôture SOL déjà présente dans la révision 13 de référence. Il ne s’y ajoute pas. Après redémarrage, la révision 14 est identique octet par octet au calcul direct de sa branche. Les deux branches restent distinctes.

| USD, arrondis pour lecture | Témoin C | Stop à 165 |
|---|---:|---:|
| Solde SOL après sortie | 9 985,062553 | 9 994,135986 |
| Frais cumulés SOL | 0,593804 | 0,599251 |
| Résultat réalisé SOL | −14,937447 | −5,864014 |
| Équité des quatre poches | 39 985,062553 | 39 994,135986 |

## Contrôles

- **V1 — [Décision](../../models/paper-stop-reconcile.test.ts) et [reprise bornée](../../packages/backtest/test/abc-book.test.ts).** La sortie correspond exactement à la [projection P2.1m](evidence-paper-stop-interlock-cloud-2026-12-25.json). Le dernier échange reste à +30 ms, sans antidatation. Le chemin standard refuse toujours ce livre au-delà de +1 ms. Seul le livre corrigé vérifié peut emprunter le chemin dédié pour la bougie synthétique suivante.
- **V2 — [Journal SQLite](../../apps/agent/test/stop-container/reconcile-store.test.mjs) et [entrées refusées](../../apps/agent/test/stop-container/reconcile-step.test.mjs).** Quatre lignes (deux par branche), une seule écriture de sortie anticipée, aucune pour le témoin. Rejeu identique sans effet, ancien livre refusé en substitution, transaction interrompue annulée, corruption détectée.
- **V3 — [Banc de reprise](../../apps/agent/test/stop-container/reconcile-bench.test.mjs).** Un nouveau processus par branche lit uniquement SQLite. Les quatre poches avancent de cinq minutes. SOL reste à plat, sans nouveau débit. BTC reste sans exposition. ETH et XRP réservent chacun 727,305331 USD dans les deux branches : ordres limites simulés en attente, pas des achats exécutés.

Contrôle indépendant en lecture seule avec SQLite et Python `Decimal` : quantité `q = 5.183766069736804`, frais de sortie `q × 165 × 0.0006`, solde `9139.327777462458 + q × 165 − frais de sortie`, résultat `q × (165 − 166.0322265625) − frais de sortie`. Le prix moyen inclut déjà les frais d’entrée. Le résultat journalier correspond au solde moins 10 000 USD. Écarts absolus inférieurs à 10⁻⁹ USD. Les trois autres poches sont identiques au témoin à chaque révision.

## Reproduction locale

Depuis la racine, dépendances du projet installées, Node 22 (mesure : 22.23.3) :

```sh
pnpm --filter @dodash/models build
d=$(mktemp -d)
for i in 1 2; do
  node apps/agent/test/stop-container/reconcile-bench.mjs "$d/run$i" > "$d/$i.json" || exit 1
  sqlite3 -readonly "$d/run$i/settlement.sqlite" 'PRAGMA integrity_check; SELECT id,seq FROM reconcile_head; SELECT count(*) FROM reconcile_exit;'
done
cmp "$d/1.json" "$d/2.json"
cmp "$d/run1/settlement.sqlite" "$d/run2/settlement.sqlite"
```

La comparaison des fichiers porte sur un même environnement ; le résumé inclut la version Node. Les empreintes des instantanés sont contrôlées séparément.

**Limite :** une position longue synthétique, sans ordre en attente au règlement, une seule bougie supplémentaire et aucun changement de jour UTC. L’écart de résultat entre scénarios ne mesure pas un avantage de marché. Aucun déploiement, accès au marché ou ordre externe.
