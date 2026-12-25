# P2.1t — Sorties au prix du carnet et reprise sur bougies variables

25 décembre 2026 UTC · Node 22.23.3 · Banc synthétique local, hors réseau.

[Modèle](../../models/paper-stop-depth-settlement.md) · [Revue](../../models/paper-stop-depth-settlement.review.md) · [Parent P2.1p](paper-stop-portfolio-2026-12-25.md) · [Preuves JSON](evidence-paper-stop-depth-settlement-2026-12-25.json)

## Résultat

À meilleur bid ETH identique (2 369,25 USD), le prix moyen de vente des 0,3046305049 ETH est **2 368,512613 USD** lorsque 0,08 ETH est disponible au premier niveau, contre **2 369,070666 USD** lorsque 0,25 ETH est disponible. Le solde est vendu au niveau suivant à 2 368,25 USD. La différence nette est de **0,169898 USD** après 6 pb de frais, sans second glissement. La vente XRP de 311,94163704 unités atteint 2,312320573 USD en moyenne. Ces observations illustrent la profondeur simulée, pas la rentabilité d’une stratégie.

Chaque branche repart du même livre 15 vérifié, le 23 décembre à 12:15 UTC. Publication simulée à T + 273,101 s, créneaux de 5 s à partir de T + 275 s. Les doubles contacts sont reçus à T + 280,351 s, la vente ETH isolée à T + 290,351 s. Le règlement précède le traitement des bougies closes à 12:20 et 12:25. Montants en USD, arrondis uniquement pour la lecture.

| Branche | Équité après stops | Exposition après stops | Équité à 12:25 | Suite |
|---|---:|---:|---:|---|
| Sans contact | 39 993,99 | 1 454,61 | 39 993,41 | Deux ventes sur limite |
| ETH seul | 39 987,77 | 727,31 | 39 987,41 | Vente XRP sur limite |
| ETH puis XRP | 39 981,34 | 0,00 | 39 981,34 | Aucune autre vente |
| XRP puis ETH | 39 981,34 | 0,00 | 39 981,34 | Même livre final |
| Double, ETH plus profond | 39 981,51 | 0,00 | 39 981,51 | Aucune autre vente |
| Profondeur ETH insuffisante | 39 987,56 | 727,31 | — | `INSUFFICIENT_DEPTH` |
| Lecture ETH manquante | 39 987,56 | 727,31 | — | `INCOMPLETE` |

Le moteur propose à 12:20 une limite SELL pour chaque position restante des branches autorisées. Les limites sont exécutées à 12:25 avec 1 pb de frais. Les bas des bougies qui franchissent les anciens stops ne provoquent pas de deuxième vente. Dans les deux cas bloqués, seule la vente XRP est comptabilisée. ETH conserve sa protection et aucune bougie suivante n’est traitée. L’identité des soldes ne suffit pas pour autoriser une reprise.

## Contrôles

- **V1** — `models/paper-stop-depth-settlement{,.machine}.test.ts` : modèle et acteur, identité, égalité au stop, profondeur, trous et délais, frais, soldes, ordres couverts et états terminaux.
- **V2** — `packages/backtest/test/depth-settlement.test.ts` et `depth-replay-cases.ts` exécuté par `abc-settled.test.ts` : source, journal, prix, heures, soldes et indicateurs substitués, liaison au pas suivant et consommation unique. Le moteur repart du parent **non corrigé**, reconstitue la vente depuis le journal, vérifie les indicateurs et recalcule les quatre poches. Le témoin et le deuxième pas empruntent la voie ordinaire. Les autorisations historiques P2.1n/r restent séparées.
- **V3** — `apps/agent/test/stop-container/depth-store.test.mjs` et `settlement-bench.test.mjs` : écriture concurrente, doublon, rollback de la seconde sortie, corruption, relecture et redémarrage dans un processus neuf après `SETTLED`. Deux répétitions du banc : JSON identiques et quatre fichiers SQLite identiques octet pour octet (SHA-256 `aa221e65a036203eb5c3f87d577560e177bc050837e65abba749c2b956b5d4fe`).
- Vérification indépendante en lecture seule par `sqlite3` et `Decimal` Python : 75 événements, 9 ventes sur stop et 3 ventes sur limite **par base**, sur sept branches indépendantes. Recalcul depuis les quantités initiales et les niveaux bruts : VWAP, commissions, cash, réalisé, équité, résultat journalier, positions, expositions et intégrité des journaux. Écart absolu maximal inférieur à 10⁻⁹ USD.

## Portée

Les prix et heures de sortie ne sont pas épinglés. L’origine du livre reste bornée au parent synthétique 15, LONG, sans limite en attente au départ et sans changement de journée. La reprise n’est donc pas encore ouverte à un livre C public quelconque. Les carnets de P2.1s, observés à plat, n’ont pas été réutilisés. Aucun ordre réel, déploiement, service continu ni raccordement au dashboard.

## Reproduction

Depuis la racine, dépendances installées et Node 22 :

```sh
set -e
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/test/stop-container
node "$s/reconcile-bench.mjs" "$d/base" > "$d/base.json"
node "$s/portfolio-bench.mjs" "$d/base/settlement.sqlite" "$d/source" > "$d/source.json"
for i in one two; do
  node "$s/depth-bench.mjs" "$d/source" "$d/$i" > "$d/$i.json"
  cmp "$d/$i/direct.sqlite" "$d/$i/restart.sqlite"
done
cmp "$d/one.json" "$d/two.json"
cmp "$d/one/direct.sqlite" "$d/two/direct.sqlite"
```
