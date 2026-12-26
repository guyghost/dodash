# P2.1v — Surveillance du stop pendant les calculs de C

26 décembre 2026 · [Modèle](../../models/paper-stop-market-relay.md) · [Revue](../../models/paper-stop-market-relay.review.md) · [Mesures et empreintes](evidence-paper-stop-market-relay-2026-12-26.json)

**Sur le témoin synthétique, 119 créneaux sur 119 ont été servis**, dont 14 entre chaque clôture et la publication suivante. Les huit scénarios complets ont donné le même journal et le même livre final avec et sans redémarrage. Deux autres scénarios ont arrêté le calcul comme prévu, sans vente ni publication. Ce résultat valide le relais logique sur deux clôtures, pas une disponibilité continue en production.

## Deux horloges distinctes

- **Simulation UTC.** T = 12:00:00, publication de C12 à T+73,205 s. Premier créneau T+75 s, puis toutes les 5 s jusqu’à T+665 s si la position reste ouverte. Pour D = T+300 puis T+600 s, lancement à D+60 s, résultat injecté à D+68 s, publication à D+69,264 s. Cette dernière durée vient de [P2.1u](paper-stop-market-window-2026-12-26.md), où le portefeuille réel était à plat. La génération précédente conserve donc les créneaux D à D+65 s inclus. Aucun rattrapage ni nouvelle observation après la dernière publication.
- **Temps réellement mesuré.** Dans le JSON, `wall` donne en µs depuis le lancement les bornes du calcul dans l’enfant, la livraison au parent et la réservation/réception des lectures injectées. Sur les 32 calculs livrés, 16 n’avaient plus de position à surveiller. Dans chacun des 16 autres, les deux observations ont été réservées et reçues entre le début et la fin du calcul enfant. Cela ne prouve ni parallélisme CPU, ni cadence réelle de 5 s : les deux lectures synthétiques ne sont pas espacées de 5 s murales. Un résultat trop rapide aurait donné `NO_OVERLAP`.
- **Livraison mesurée :** médiane 2,830 s, maximum 23,510 s. Dans un cas sur 32 (`maintain`, reprise, C14 à plat), la livraison a dépassé les 9,264 s séparant le lancement de la publication simulée. Quatre groupes tournaient en parallèle sur la même machine, avec d’autres tests. Ces mesures ne constituent ni un budget garanti ni une estimation de latence réseau. La prochaine étape doit piloter la publication par la réception réelle et garder la surveillance active jusqu’au changement effectif de génération.

## Résultats par scénario

Les colonnes de lectures comptent les réponses, non les réservations. Les temps sont relatifs à T. Une vente par stop est distincte d’une sortie native de la stratégie.

| Scénario | Carnets | Relais 13 / 14 | Résultat et reprise |
|---|---:|---:|---|
| `control` | 119 | 14 / 14 | Maintien, sans ordre ; reprise après publication 13. |
| `native` | 59 | 14 / 0 | Sortie native publiée en 13 ; aucune lecture à plat. |
| `before` | 45 | 0 / 0 | Stop à 295 s ; reprise après vente, C13 tient compte du règlement. |
| `waiting` | 52 | 7 / 0 | Stop à 330 s ; reprise après vente, pas d’effet rétroactif à 300 s. |
| `maintain` | 59 | 14 / 0 | Stop à 365 s ; le maintien calculé ne rouvre pas la position. |
| `reversal` | 59 | 14 / 0 | Stop à 365 s ; la sortie native concurrente est écartée, sans seconde commission. |
| `renewed` | 60 | 14 / 0 | Stop à 370 s sous C13, après reprise ; règlement intégré en 14. |
| `second` | 119 | 14 / 14 | Stop à 665 s sous C13 pendant C14 ; correction terminale, aucun pas 15. |
| `gap` | 46 | 1 / 0 | 47e demande sans réponse à 305 s : `INCOMPLETE`. |
| `thin` | 59 | 14 / 0 | Profondeur insuffisante à 365 s : `INSUFFICIENT_DEPTH`, calcul abandonné. |

Le contrôle `MATCH` exige un rejeu hors ligne 1→14 dans un nouveau processus. Les huit reprises sûres se font après `SOLD` pour `before` et `waiting`, après `PUBLISHED` en 13 pour les six autres. Les deux arrêts sont répétés depuis le début, sans tentative de reprise. Une lecture ou un calcul non résolu au redémarrage impose `UNCERTAIN` ; aucune couverture n’est revendiquée pendant une panne.

## Contrôles

- **V1 — modèle et acteur.** [Tests de transitions](../../models/paper-stop-market-relay.test.ts) : `publishes at slot equality`, `does not transfer a pending response`, `requires BEGIN first`, contrôles d’identité, refus des stops desserrés, délais, veto, arrêt et reprise. [Acteur](../../models/paper-stop-market-relay.machine.test.ts) : `actor serves 119 consecutive slots` vérifie la parité avec la réduction pure à chaque événement.
- **V2 — exécution.** [Cas courtier](../../packages/backtest/test/market-relay-cases.ts) : `prices the complete first contact`, `refuses partial depth` et `admits only 14 after …` vérifient le prix à deux niveaux, les frais de 6 pb, le risque, l’usage unique et les substitutions, y compris après recalcul des empreintes. [Moteur](../../apps/agent/scripts/paper-stop-market-relay-engine.test.mjs) : `pre-close sale`, `replaces a computed closure after RESULT` et `rejects recomputed hashes`. Le chemin incrémental ne rejoue pas le préfixe 1→12. La voie protégée de C14 revérifie le candidat C13 natif si nécessaire, sans nouvelle réservation ni publication de C13.
- **V3 — persistance et processus.** [SQLite](../../apps/agent/scripts/paper-stop-market-relay-store.test.mjs) : `recovers unresolved`, `refuses stale writers`, `rolls back log, state and sale` et `rejects corrupt evidence`. [Banc](../../apps/agent/scripts/paper-stop-market-relay.test.mjs) : `two processes serve 119 slots across a restart` et refus des entrées non prévues. Le premier diagnostic de développement a révélé une fermeture du canal IPC avant transmission complète du résultat. Le calculateur conserve désormais le canal jusqu’à la fin de l’envoi. Les mesures publiées correspondent aux exécutions après correction.
- **Vérification indépendante.** Inspection SQLite en lecture seule et calcul décimal séparé sur les 20 journaux : 1 356 réservations, 1 354 réponses, deux absences injectées, 12 ventes par stop (six scénarios × deux). Créneaux, ordre des événements, empreintes des sources, raccords, pas, publications, journal et unicité des sorties vérifiés. Écart absolu maximal observé sur les montants recalculés inférieur à 3 × 10⁻¹³ USD, pour une tolérance de 10⁻⁹. Nouvelle relecture des 20 journaux sur la version finale du modèle et rejeu complet des huit traces distinctes terminées : mêmes résultats.

**Non-régression.** 1 679 tests modèles, 316 backtest, 1 531 agent réussis (27 ignorés), dont 15 + 6 + 24 tests dédiés. `pnpm lint`, `pnpm check` et `pnpm test --concurrency=1` réussis (20/20 tâches pour les deux derniers), scan des secrets sans détection. Le contrôle Biome étendu signale toujours le format et l’ordre des imports dans deux fichiers partagés (`models/index.ts`, `packages/backtest/src/replay.ts`), comme avant cette étape ; pas de reformatage global.

## Reproduction hors ligne

Depuis la racine, dépendances du dépôt installées, paquets de travail construits et Node 22. Le rapport conserve la version effectivement déclarée par le banc. Le répertoire cible doit être neuf ; seules les données techniques du rapport sont destinées au dépôt.

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-relay
pnpm --filter @dodash/backtest exec vitest run abc-market-window
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-market-relay
umask 077
d=$(mktemp -d)
node --no-experimental-fetch apps/agent/scripts/paper-stop-market-relay.mjs "$d/session" > "$d/report.json"
```

La commande sans filtre partage un seul préfixe synthétique entre les scénarios. Pour ces mesures, quatre invocations séparées ont regroupé `control native`, `before waiting gap thin`, `reversal maintain` et `renewed second`, avec des dossiers distincts et les mêmes quatre empreintes initiales. Comparer les résultats et `journalHash` par scénario, pas les temps muraux. Aucun accès au marché, aucune base d’un essai antérieur, aucune activation Cloudflare, campagne ou connexion au dashboard. Le banc couvre au plus une position LONG, sans ouverture pendant la surveillance ni passage de minuit.
