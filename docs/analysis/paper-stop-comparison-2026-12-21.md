# P2.0u — Comparer les mêmes sorties à 5 et 15 secondes

**11 prix exploitables à chaque cadence, mais seulement 8 transactions communes sur 21.** Résultat d’un test construit, pas une fréquence attendue sur le marché. Les prix sont générés à partir des stops, indépendamment des règlements ultérieurs : ils ne constituent pas une trajectoire historique cohérente avec les bougies. Aucune conclusion de rentabilité ou de cadence optimale.

## Ce qui a été mesuré

La [semaine de répétition](paper-stop-bridge-2026-12-21.md) a été lue une seule fois par essai. Même journal C, 2 016 révisions, 8 064 publications, 21 entrées LONG et 21 sorties, aucune position finale. Le témoin sans heures de publication garde 21 observations incomplètes par cadence et des écarts `null`. Le registre des prix, quantités, horaires d’exécution et frais reste identique avec injection.

La [commande](../../apps/agent/scripts/paper-stop-comparison.mjs) injecte une publication à +60,001 s après chaque clôture. Premier créneau à +65 s ou +75 s. La partie antérieure à la publication n’est pas couverte. Les deux cadences partagent le même carnet aux créneaux communs. 1 356 sollicitations en mémoire, dont 3 absences provoquées ; aucun appel réseau. Les sept scénarios du [protocole](../../models/paper-stop-comparison.md) tournent selon le rang d’ouverture par actif, trois occurrences chacun.

| 5 s | 15 s | Transactions | Explication |
|---|---|---:|---|
| Prix complet | Prix complet | 8 | 3 mouvements durables, 3 contacts communs, 2 contacts différés |
| Prix complet | Aucun contact | 3 | Rebond avant le créneau à 15 s |
| Incomplet | Prix complet | 3 | Premier créneau à 5 s manquant, même si un prix suit |
| Profondeur insuffisante | Profondeur insuffisante | 3 | Pas de remplacement du premier contact |
| Aucun contact | Aucun contact | 4 | 3 trajectoires sans contact et 1 SOL déjà clos avant le contact différé |

## Contrôle arithmétique, USD fictifs

Sur les **8 mêmes sorties** : net C −4,795232 ; écart 5 s contre C −43,334095 ; écart 15 s contre C −44,262332. L’écart entre cadences de +0,928238 est imposé par les scénarios : 3 baisses prolongées avec franchissement à 1 puis 5 pb, 5 égalités. Les 13 autres sorties n’entrent dans aucun de ces montants. Le net C de toutes les sorties (−47,279390) n’est pas le dénominateur de la comparaison.

Recalcul indépendant sur chaque LONG chiffrable avec le meilleur bid (un niveau suffisant ici) : `quantité × (bid × 0,9994 − entrée brute) − frais d’entrée − net C`. Contrôle des stops en vigueur, des 16 cases de la matrice et des totaux à 10⁻⁸ USD près. [Données complètes](evidence-paper-stop-comparison-2026-12-21.json).

## Vérifications et reproduction

- V1 — [Tests du modèle](../../models/paper-stop-comparison.test.ts) : exclusions, paires vides, frais LONG/SHORT, identités, dates, compteurs et dérives numériques.
- V2 — [Tests de l’adaptateur](../../apps/agent/scripts/paper-stop-comparison.test.mjs) : marché simulé causal, stop actualisé, profondeur et trous, refus des bases invalides. [Tests du raccordement](../../apps/agent/scripts/paper-stop-bridge.test.mjs) : partage, annulation et arrêt.
- V3 — Test hebdomadaire explicite dans la même suite : comparaison du témoin au JSON P2.0t, deux rapports identiques, empreinte SQLite inchangée. Copie altérée également refusée par la commande. Depuis la racine, Node 22.23.3 et SWI-Prolog :

```sh
set -e
d=$(mktemp -d)
pnpm --filter @dodash/models build
node apps/agent/scripts/abc-experiment.mjs simulate "$d/week.sqlite" > "$d/week.json"
STOP_COMPARISON_FIXTURE="$d/week.sqlite" pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-comparison.test.mjs
node apps/agent/scripts/paper-stop-comparison.mjs simulate "$d/week.sqlite" > "$d/report.json"
cmp "$d/report.json" docs/analysis/evidence-paper-stop-comparison-2026-12-21.json
```

Prochaine décision : définir une source C contemporaine isolée, conserver l’heure de publication effective et les carnets synchronisés, et tracer séparément la période non observée avant publication. Prévoir une durée et un budget bornés, une procédure d’arrêt, des fenêtres indépendantes et une autorisation avant toute collecte. Un essai sans position doit rester sans résultat financier.
