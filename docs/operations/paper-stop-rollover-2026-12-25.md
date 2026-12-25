# P2.1r — Reprise de C et deux changements de journée UTC

25 décembre 2026 UTC · Node 22.23.3 · Simulation locale, sans déploiement, marché externe ni ordre réel.

[Modèle](../../models/paper-stop-rollover.md) · [Revue](../../models/paper-stop-rollover.review.md) · [Règlement source P2.1q](paper-stop-settlement-2026-12-25.md) · [Preuves détaillées](evidence-paper-stop-rollover-2026-12-25.json)

## Reprise immédiate

Le banc ouvre le journal source en lecture seule et vérifie les cinq lots avant d’avancer. La décision et les octets du livre sont nécessaires. `xrp` et `shallow` ont **le même instantané**, pas le même droit de reprise.

| Lot à 12:20 UTC le 23 décembre | Résultat au pas suivant | Positions protégées restantes |
|---|---|---|
| Témoin | Pas 17 ordinaire | ETH, XRP |
| ETH vendue | Pas 17 vérifié | XRP |
| XRP vendue | Pas 17 vérifié | ETH |
| Deux ventes | Pas 17 vérifié puis voie ordinaire | Aucune |
| Profondeur ETH insuffisante | `INSUFFICIENT_DEPTH`, aucun pas 17 | ETH, reprise bloquée |

Le modèle n’autorise pas à arrondir les heures de vente. L’adaptateur reconnaît les trois couples exacts livre/décision et ne traite qu’une bougie plate après la révision 16. Chaque autorisation par position vendue est consommée à la première tentative. Les autres produits et tous les pas suivants utilisent le contrôle standard. Les 30 et 40 ms restent inscrites dans le dernier échange ETH et XRP.

## Journées et redémarrages

Le chemin long prolonge **seulement la double sortie**, sur des bougies synthétiques plates de cinq minutes. Le moteur de calcul des indicateurs traite des fenêtres de marché indépendantes en parallèle ; les décisions C et les écritures restent séquentielles. Une opération inattendue invalide ce témoin, elle n’est pas filtrée. La base du jour est l’équité marquée précédente, jamais le capital initial réinjecté. Les frais cumulés et le résultat réalisé restent inchangés.

**Résultat : 429 pas de 5 minutes sans trou**, du 23 décembre à 12:20 (source) au 25 à 00:05 UTC. Le calcul continu et les quatre reprises après 155, 156, 443 et 444 donnent des bases SQLite identiques octet pour octet. Chaque base contient 432 écritures : 429 pour le parcours long et trois contrôles au pas 17. Aucune opération supplémentaire.

| Clôture UTC | Révision | Capital USD | Résultat du jour USD |
|---|---:|---:|---:|
| 23 décembre 23:55 | 155 | 39 981,70 | −18,30 |
| 24 décembre 00:00 | 156 | 39 981,70 | 0,00 |
| 24 décembre 23:55 | 443 | 39 981,70 | 0,00 |
| 25 décembre 00:00 | 444 | 39 981,70 | 0,00 |
| 25 décembre 00:05 | 445 | 39 981,70 | 0,00 |

Contrôle indépendant en Python (`sqlite3` en lecture seule et `Decimal`, tolérance absolue 10⁻⁹ USD) sur les deux bases : chaîne des empreintes et horaires, 432 écritures chacune, huit ouvertures de fenêtre par parcours, dernier prix marqué, équité, exposition, résultat du jour, positions, protections, frais et réalisé. Comparaison de l’empreinte source avec P2.1q et contrôle des montants des variantes.

## Cas complémentaires indépendants

Les limites initiales ETH et XRP étaient déjà exécutées à la révision 15. Le test d’ordre en attente utilise donc un autre scénario, persisté avant minuit puis restauré dans un processus distinct :

- **ETH protégée** : 7 800 USD en espèces et 1 ETH, coût moyen 2 200, dernier prix marqué 2 300. La fenêtre s’ouvre à 10 100 USD. Le nouveau prix de 2 310 donne +10 USD dans la nouvelle journée.
- **BTC en attente** : la réservation de 800 USD reste incluse dans l’exposition avant échéance. Si la limite de 0,01 BTC est atteinte à 79 000 USD, une seule commission de 0,079 USD est appliquée ; la trésorerie BTC vaut 9 209,921 USD. Si elle expire sans exécution, ni frais ni réservation résiduelle. Une observation ambiguë bloque la suite et conserve les 800 USD réservés.
- **Seuil consolidé** : à −1 000 USD de résultat journalier, une proposition d’augmentation est refusée. Le lendemain, la même sonde passe avec +10 USD de résultat journalier. Ce n’est pas une exécution.

## Couverture et reproduction

- **V1** — `models/paper-stop-rollover{,.machine}.test.ts` : admissions, veto, substitution, grille, transitions, fenêtres, doublons et terminaux.
- **V2** — `packages/backtest/test/abc-settled.test.ts`, `abc-book.test.ts`, `rollover-variants.test.mjs` : temps exacts, contrôles ordinaires, autorisations, position marquée, limites et seuils. `paper-stop-day.test.mjs` et `paper-stop-publication.test.mjs` couvrent les appelants historiques du calcul des indicateurs.
- **V3** — `settlement-store.test.mjs`, `rollover-{store,run}.test.mjs` : source incomplète, tête étrangère ou périmée, concurrence, interruption, incohérences comptables et corruption. Le banc complet ci-dessous vérifie la continuité sur les deux minuits ; il reste distinct de la suite rapide.

Depuis la racine, Node 22 et dépendances installées :

```sh
set -e
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/test/stop-container
node "$s/reconcile-bench.mjs" "$d/base" > "$d/base.json"
node "$s/portfolio-bench.mjs" "$d/base/settlement.sqlite" "$d/p" > "$d/p.json"
node "$s/settlement-bench.mjs" "$d/p" "$d/q" > "$d/q.json"
node "$s/rollover-bench.mjs" "$d/q/settlement.sqlite" "$d/r" > "$d/r.json"
cmp "$d/r/direct.sqlite" "$d/r/restart.sqlite"
```

La référence de reprise est transmise par le processus parent aux processus suivants. L’essai ne teste pas une panne de l’hôte entier, un ordonnanceur distant, un flux réel, une exécution partielle ni la rentabilité. L’exception ne généralise pas la reprise à des ventes arbitraires.
