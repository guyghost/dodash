# P2.1q — Règlement de deux stops et contrôle des réservations

25 décembre 2026 UTC · Node 22.23.3 · Banc local synthétique, sans ordre réel ni déploiement.

[Modèle](../../models/paper-stop-settlement.md) · [Revue](../../models/paper-stop-settlement.review.md) · [Sources P2.1p](paper-stop-portfolio-2026-12-25.md) · [Résultats et empreintes](evidence-paper-stop-settlement-2026-12-25.json)

## Résultat

Les cinq branches repartent des mêmes quatre poches, avec 40 000 USD au départ de la simulation. Les limites ETH et XRP ont été exécutées au pas 15. Le pas 16 ne contient aucune autre opération économique. Ce n’est pas une fusion générique de deux états concurrents.

| Branche | Équité USD | Exposition USD | Sorties comptabilisées | État |
|---|---:|---:|---|---|
| Témoin | 39 993,99 | 1 454,61 | Aucune | Terminé |
| ETH | 39 987,92 | 727,31 | ETH | Terminé |
| XRP | 39 987,77 | 727,31 | XRP | Terminé |
| Double | 39 981,70 | 0,00 | ETH et XRP | Terminé |
| Profondeur ETH insuffisante | 39 987,77 | 727,31 | XRP | Bloqué |

Le dernier état comptable est identique à la branche XRP, mais sa décision est différente. **Ne pas déduire le droit de reprendre du seul instantané** : ETH reste protégée, sans prix de sortie inventé, et toute augmentation est bloquée.

À +30 ms, ETH est vendue à 2 369 USD (commission 0,433002 USD, résultat réalisé −6,141397 USD). À +40 ms, XRP est vendue à 2,313 USD (commission 0,432913 USD, réalisé −6,289967 USD). La perte antérieure SOL de 5,864014 USD reste comptée une seule fois. Les frais totaux de 1,610627 USD sont déjà intégrés dans le résultat net de −18,295378 USD. Arrondis de présentation uniquement. Ces prix synthétiques ne mesurent pas la performance d’une stratégie.

## Réservations et risque

Les cinq livres d’origine n’ont plus d’ordre en attente. Les variantes suivantes sont des preuves séparées attachées au lot double, sans modifier ses soldes :

- La limite ETH annulable libère 23,875 USD avant la vente, sans exécution ni commission de limite. Une seule annulation est enregistrée.
- La limite BTC réserve 800 USD au prix marqué sans changer la trésorerie. Avant les ventes, une proposition fictive de 18 145,389339 USD passe sans réservation et échoue avec elle. Après les ventes, l’exposition de cette variante reste de 800 USD.
- Issue ambiguë, exécution déjà confirmée ou expiration à réconcilier : blocage, sans annulation rétroactive ni libération supposée.

Les sondes isolées à un dollar sous et au-dessus du plafond et à la limite de perte journalière vérifient la machine de risque. Aucune ne crée d’ordre. Hors périmètre : reprise au pas 17, changement de journée UTC, ventes partielles, shorts et données de marché réelles.

## Vérification

- **V1** — `paper-stop-settlement{,.machine}.test.ts` : modèle et acteur, permutations des sorties, identités, horodatages, frais, soldes et terminaux.
- **V2** — `settlement-{source,risk,store,bench}.test.mjs` : rejeu intégral des cinq journaux, courtier paper, variantes passives, risque, conflit, doublon, connexions concurrentes, interruption et écriture ignorée, corruption, réouverture et refus d’écraser la destination.
- **V3** — Deux exécutions, résumés JSON et bases SQLite identiques octet pour octet. Contrôle indépendant en Python (`sqlite3` en lecture seule et `Decimal`, tolérance absolue 10⁻⁹ USD) depuis les sorties P2.1p : quantités, prix, heures, commissions à 6 pb, trésorerie, réalisé, équité, résultat journalier, expositions, poches intactes, réservations, intégrité SQLite et empreinte source. Les cinq lots sont indépendants, pas cinq cycles successifs.

## Reproduction

Depuis la racine avec Node 22 et les dépendances installées :

```sh
set -e
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/test/stop-container
node "$s/reconcile-bench.mjs" "$d/base" > "$d/base.json"
for i in 1 2; do
  node "$s/portfolio-bench.mjs" "$d/base/settlement.sqlite" "$d/p$i" > "$d/p$i.json"
  node "$s/settlement-bench.mjs" "$d/p$i" "$d/q$i" > "$d/q$i.json"
done
cmp "$d/q1.json" "$d/q2.json"
cmp "$d/q1/settlement.sqlite" "$d/q2/settlement.sqlite"
```
