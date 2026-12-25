# P2.1p — Deux positions protégées pendant un calcul de C

25 décembre 2026 · [Modèle](../../models/paper-stop-portfolio.md) · [Revue](../../models/paper-stop-portfolio.review.md) · [Mesures et empreintes](evidence-paper-stop-portfolio-2026-12-25.json)

**Les cinq scénarios correspondent aux résultats attendus.** Seul le témoin sans franchissement accepte le livre 16. Une sortie invalide le résultat global de C sans désactiver la protection de l’autre position. Les sorties restent des projections : elles ne modifient pas encore les soldes.

## Origine des positions

Le banc lit la révision 14 corrigée de [P2.1n](paper-stop-reconcile-2026-12-25.md) dont l’empreinte est identique à [P2.1o](evidence-paper-stop-reconcile-cloud-2026-12-25.json), sans accès distant. Elle contient deux ordres, pas deux positions. La bougie 15 abaisse les plus bas ETH et XRP de 0,1 % sous les cours précédents, sans modifier les clôtures. Le moteur standard exécute les deux limites et fournit les protections. Les frais d’ouverture simulés valent 0,072731 USD par ordre.

| Produit | Quantité | Prix d’achat USD | Stop USD | Bid sans / avec contact USD |
|---|---:|---:|---:|---:|
| ETH | 0,304631 | 2 387,50 | 2 369,525096 | 2 370 / 2 369 |
| XRP | 311,941637 | 2,331543 | 2,313989 | 2,315 / 2,313 |

Le calcul 16 sur bougie plate maintient les deux positions. Le même résultat est présenté aux cinq essais indépendants après les observations. Les deux carnets correspondent au même créneau synthétique, reçus à +30 et +40 ms. Chaque transaction rouvre SQLite et reconstruit l’acteur, y compris entre les deux sorties ; ce n’est pas un arrêt forcé du système d’exploitation.

| Scénario | Sorties projetées | Décision sur 16 |
|---|---|---|
| Aucun contact | Aucune | Accepté en entier |
| ETH seul | ETH | Réconciliation requise, XRP conservé |
| XRP seul | XRP | Réconciliation requise, ETH conservé |
| Deux contacts | ETH et XRP | Réconciliation requise, aucune réouverture |
| Profondeur ETH de 0,01, XRP exécutable | XRP | Arrêt, ETH conservé sans prix inventé |

## Vérification

- V1 — [Décisions](../../models/paper-stop-portfolio.test.ts) et [acteur](../../models/paper-stop-portfolio.machine.test.ts) : LONG/SHORT, égalité, ordres inversés, trous, profondeur, jetons et refus des livres incohérents.
- V2 — [SQLite](../../apps/agent/test/stop-container/portfolio-store.test.mjs) : lecteurs concurrents, rollback, corruption, rejeu, unicité et collision de clé.
- V3 — [Intégration](../../apps/agent/test/stop-container/portfolio-bench.test.mjs) : 25 transitions et cinq sorties **réparties entre les cinq scénarios** par répétition. Les deux bases sont identiques octet par octet. Contrôle séparé en lecture seule : intégrité SQLite, clés étrangères, prix et quantités des limites, frais d’entrée en décimal, profondeur, prix de sortie et empreintes complètes 14/15/16. Aucun débit de sortie ni calcul de rentabilité.

Les dix observations ont été sauvegardées après 51,0 et 33,5 ms, avant la fin du calcul dans l’autre processus (2 031,7 et 1 591,2 ms). Livraison au banc après 2 049,8 et 1 619,6 ms. Ces durées mesurent un chevauchement de processus locaux, pas une simultanéité d’instructions CPU ou un délai de production.

## Reproduction locale

Depuis la racine, Node 22 et dépendances installées :

```sh
set -e
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/test/stop-container
node "$s/reconcile-bench.mjs" "$d/base" > "$d/source.json"
for i in 1 2; do
  node "$s/portfolio-bench.mjs" "$d/base/settlement.sqlite" "$d/run$i" > "$d/$i.json"
done
diff -qr "$d/run1" "$d/run2"
sqlite3 -readonly "$d/run1/portfolio.sqlite" 'PRAGMA integrity_check; SELECT id,seq,productId FROM portfolio_exit ORDER BY id,seq;'
```

Les chronométrages restent hors des bases. Le banc refuse de réutiliser un dossier de sortie et ne modifie pas la source. Il ne traite pas de limite encore en attente au moment du stop. Aucun déploiement, accès au marché ou ordre externe.
