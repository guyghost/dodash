# P2.0z — Répétition opérationnelle du 22 décembre 2026

**Répétition terminée ; campagne non programmée, activation bloquée.** Les [résultats](evidence-paper-stop-campaign-2026-12-22.json) décrivent des compteurs synthétiques, pas une semaine de calcul de C ni des réponses Hyperliquid. Aucun prix, ordre ou résultat financier. Le [protocole](../../models/paper-stop-campaign.md) et sa [revue](../../models/paper-stop-campaign.review.md) distinguent cette répétition d’une collecte autorisée.

## Calendrier candidat (UTC)

`STOP-C-20270303-v1` : C seul, BTC, ETH, SOL et XRP, quatre poches fictives de 10 000 USD. Les 200 bougies d’échauffement commencent le 2 mars 2027 à 07:20, soit 7 h 20 après la dernière période réservée. Semaine du 3 mars 00:00 inclus au 10 mars 00:00 exclu. Premier réveil à 00:06 le 3, dernier à 00:01 le 10 pour traiter la dernière clôture, sans prolonger les observations ni forcer une liquidation. Aucun report automatique si la fenêtre est manquée.

## Ce qui a été compté

Le journal `LOCAL-STOP-C-20270303-v1` contient une initialisation, 2 016 réservations et 2 016 validations. Les sept jours comportent chacun 288 lots, classés selon le début de la bougie. Cela représente 8 064 décisions simulées et 8 064 requêtes de bougies simulées (16 924 lignes avec les recouvrements). L’état final `ended` ne comporte plus d’échéance.

| Cadence | Éligibles | Tentées | Valides | Non tentées | Échouées |
|---|---:|---:|---:|---:|---:|
| 5 s | 241 740 | 241 692 | 239 559 | 48 | 2 133 |
| 15 s | 80 580 | 80 564 | 79 853 | 16 | 711 |

Le scénario fait varier le nombre d’actifs de zéro à quatre. Après trois jours, le journal est fermé puis rouvert le 6 mars à 00:02:05 simulées. Les 12 créneaux manqués par actif, de 00:01:05 à 00:02:00 incluses, restent absents. Les échecs périodiques consomment leur tentative. Les deux taux de 99,098 % résultent du scénario, pas d’une mesure de disponibilité. FAST_15 réutilise FAST_5 : 241 692 + 8 064 = **249 756** tentatives simulées, et non la somme des deux fréquences. Plafond théorique : 483 840 lectures L2 + 8 064 requêtes de bougies = **491 904**, sans relance. Ce plafond ne valide pas les quotas d’une IP partagée.

## Contrôles

- V1 — [Cœur](../../models/paper-stop-campaign.ts) et [acteur](../../models/paper-stop-campaign.machine.ts) : disjonction, grille complète, budgets maximaux, attente, limite de retard, veto d’armement et arrêt terminal.
- V2 — [Journal](../../apps/agent/scripts/paper-stop-campaign-storage.mjs) et [commandes](../../apps/agent/scripts/paper-stop-campaign.mjs) : reprise sur préfixe validé, arrêt durable sur réservation incertaine, STOP ou 429, conflits, altérations et troncature. La relecture reproduit le rapport à l’octet près ; l’empreinte SQLite est inchangée après lecture et refus d’écrasement.
- V3 — Recalcul indépendant en Python sur SQLite en lecture seule : empreinte du manifeste, 4 033 états et empreintes chaînées, compteurs par lot, par jour et cumulés identiques. La chaîne n’est pas une signature externe. Le contrôle numérique ci-dessous est distinct de la simulation.

## Pourquoi l’activation reste bloquée

Sur l’oracle V1 de 144 lots, Node 26.15.1 standard diffère de Node 22.23.3 aux lots 4, 46, 63 et 110 : 15 écarts de confiance, tous `NO_ACTION`, sans changement des opérations. Le diagnostic local `--no-use-std-math-pow` retrouve 144/144 lots et vérifie 16 instantanés Tau. Ni le profil par défaut ni l’oracle n’ont été changés. Ce résultat ne certifie pas l’environnement cible.

Les six preuves propres à la campagne manquent : manifeste de l’artefact, parité numérique sur cible, veille indépendante, STOP durable sur cible, budget partagé et approbation. Avant toute collecte, raccorder le livre C, les publications et les observations à un journal durable par tentative, puis soumettre l’ensemble à une revue et à un accord distincts. Aucune commande réseau n’est proposée ici.

## Reproduire localement depuis la racine

```sh
pnpm --filter @dodash/models build
d=$(mktemp -d)
s=apps/agent/scripts/paper-stop-campaign.mjs
node "$s" prepare # code 2 : bloqué, puis expiré dès le début
node "$s" simulate "$d/week.sqlite" > "$d/run.json"
node "$s" report "$d/week.sqlite" > "$d/report.json"
cmp "$d/run.json" "$d/report.json"
# Node 22 de référence, Node 26 local ci-dessous et SWI-Prolog 11.0.3
node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node # code 1 : divergence
node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node --compat-v1
```
