# P2.1w — Surveillance du stop jusqu’à la publication effective

26 décembre 2026 · [Modèle](../../models/paper-stop-market-clock.md) · [Revue](../../models/paper-stop-market-clock.review.md) · [Mesures et empreintes](evidence-paper-stop-market-clock-2026-12-26.json)

**120 créneaux servis sur 120.** L’observateur a reçu le carnet déclenchant le stop 747 ms après l’ancienne date fixe de publication et 6,454 s avant la livraison de C14. La vente paper est restée acquise : le résultat calculé sur l’ancienne position ne l’a pas rouverte. Verdict temporel `PASS`, rejeu économique `MATCH`.

## Mesures de l’unique essai chronométré (V3)

Du premier au dernier départ, 594,990 s se sont écoulées. Les 119 intervalles ont duré de **4,979 à 5,022 s**, médiane 5,000 s. Le retard au départ par rapport à la grille a été de 9 ms en médiane et de 28 ms au maximum (limite 500 ms). Le retard maximal à réception était également de 28 ms (limite 2 000 ms) : la réponse est produite localement, sans latence réseau. Écart maximal entre les deux horloges : 7 ms.

| Mesure | C13 | C14 |
|---|---:|---:|
| Lancement après la clôture | 60,009 s | 60,016 s |
| Démarrage du processus jusqu’à prise en charge | 195 ms | 376 ms |
| Attente avant calcul | 0 ms | 12 001 ms |
| Calcul natif | 3 330 ms | 4 067 ms |
| Transport du résultat | 16 ms | 5 ms |
| Livraison après la clôture | 63,550 s | 76,465 s |
| Décision de publication / confirmation après la clôture | 63,648 / 63,656 s | 76,531 / 76,542 s |
| Marge avant expiration à la confirmation | 46,344 s | 33,458 s |
| Lectures de l’ancienne révision depuis la clôture | 13 | 15 |
| Lectures entre lancement et livraison / pendant le calcul natif | 1 / 0 | 3 / 0 |

C12 a servi 58 créneaux et C13 les 62 suivants. Le contact à T+670,011 s sous C13 a été enregistré à T+670,019 s. Le courtier paper a vendu la totalité sur deux niveaux au prix moyen pondéré par le volume, avec une seule commission de 6 points de base. C14 a conservé la nouvelle bougie mais écarté le maintien de la position. La vente a eu lieu **pendant l’attente imposée**, avant le début du calcul à T+672,393 s. Les quatre lectures entre lancement et livraison ne prouvent pas de chevauchement avec le calcul natif.

## Protocole

L’essai local emploie une horloge monotone non accélérée, contrôlée contre le temps civil écoulé. Les dates, bougies et carnets restent **synthétiques**. T désigne la clôture fictive de C12 à midi UTC, pas l’heure du lancement. Après la préparation de C12, l’origine est T+73,205 s. Les 120 créneaux attendus vont de T+75 à T+670 s, espacés de 5 s. On ne décale pas la grille après une réponse lente. Aucune lecture de rattrapage n’est admise.

Pour chaque clôture D (T+300 puis T+600 s), le calcul doit être lancé entre D+60 et D+60,500 s et la publication confirmée avant D+110 s. [P2.1v](paper-stop-market-relay-2026-12-26.md) simulait une publication à D+69,264 s. Ici, la révision déjà publiée conserve la surveillance jusqu’à la vente ou au remplacement effectif. Le créneau décisif tombe à D14+70 s, soit **736 ms après l’ancienne échéance**. C14 attend volontairement 12 s dans un processus isolé avant son calcul. Le parent ne retarde pas la livraison d’un résultat disponible.

## Vérification

- **V1 — 14 tests du modèle et de l’acteur.** [Transitions](../../models/paper-stop-market-clock.test.ts) : `keeps the absolute grid` (500/501 et 2 000/2 001 ms), `rejects civil jumps`, `requires BEGIN`, `delivers during a read`, `publishes at equality`, `rechecks after preparation`, `expires with no callback`, `rejects a stale token`, `requires injected delay` et `keeps failures and stops terminal`. [Acteur](../../models/paper-stop-market-clock.machine.test.ts) : `replays 120 serialized slots` compare acteur, réduction pure et relais durable.
- **V2 — effets et temps injectés.** [Banc](../../apps/agent/scripts/paper-stop-market-clock.test.mjs) : `delivery at T+…` attribue une seule fois le créneau de 365 s à C13 si la livraison arrive 1 ms avant, à C12 si elle arrive 101 ms après. Dans `delivers during an outstanding quote`, la livraison à T+365,050 s attend la réponse à T+365,100 s avant publication. Le scénario injecté complet sert 120 créneaux, règle une seule vente et obtient `PASS/MATCH`. Ses durées ne sont pas des mesures. `never retries or publishes` couvre départ tardif, expiration sans réponse, dérive et déconnexion ; `interrupts a running job` vérifie l’arrêt.
- **V2 — processus et journal.** [Processus](../../apps/agent/scripts/paper-stop-market-clock-job.test.mjs) : `timestamps IPC receipt before exit`, `rechecks the monotone deadline`, `reaps a child` et `delivers an isolated native C13 step`. [Trace](../../apps/agent/scripts/paper-stop-market-clock-trace.test.mjs) : `binds every durable row`, `rejects rehashed … substitution`, `checks source evidence` et `refuses public paths`. Une trace injectée ne peut pas être requalifiée en mesure réelle en modifiant simplement son étiquette.

- **V3 — `WALL` et contrôle indépendant.** Node 22.23.3, une session de 10 min 34 s environ, préparation et premier rejeu inclus. Des tests de régression à priorité réduite tournaient en parallèle. Le contrôle Python indépendant a reconstruit en lecture seule les 248 événements SQLite, les empreintes des états, les deux publications, les échéances et la vente, avec calcul décimal séparé des montants (tolérance 10⁻⁹ USD). Les temps de vente différents expliquent que les livres finaux injecté et chronométré aient des empreintes distinctes.
- **Version contrôlée.** Après le démarrage, le modèle pur a reçu un contrôle supplémentaire : l’heure du carnet local doit être celle de l’envoi. La vérification de la trame imposait déjà cette égalité. C’est le seul écart constaté entre les deux versions compilées du superviseur ; le relais économique est inchangé. Le rejeu hors ligne avec la version finale produit un rapport identique octet pour octet dans chaque mode. Les six fichiers privés de l’essai chronométré ont gardé leurs empreintes. Il n’y a pas eu de seconde session.

**Non-régression.** 1 693 tests modèles, 316 backtest et 1 571 agent réussis (27 ignorés), dont 14 tests modèles et 40 tests agent dédiés. `pnpm lint` réussi avec deux avertissements existants ; `pnpm check` et `pnpm test --concurrency=1` : 20/20 tâches chacun.

**Portée.** Une position longue, deux clôtures, un seul hôte. Ni cotations publiques, ni ordre réel, ni déploiement Cloudflare. Cet essai ne mesure pas les délais de marché, ne couvre pas une panne et ne garantit pas la cadence sur une autre machine. Le prochain contrôle utile est de vérifier la même attribution des créneaux dans le moteur autonome, avec ses délais de persistance et de communication propres.

## Relecture hors ligne

Depuis la racine, avec Node 22, les dépendances installées et les paquets du dépôt construits :

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models exec vitest run paper-stop-market-clock
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-market-clock
```

Ces tests ne lancent pas de session chronométrée. Pour contrôler un dossier privé **déjà terminé**, `node --no-experimental-fetch apps/agent/scripts/paper-stop-market-clock.mjs report "$DOSSIER"` reconstruit la trace et, en cas de succès, rejoue les étapes 1→14 dans un nouveau processus. Le JSON publié est un extrait technique, pas un substitut à la base privée. Une nouvelle session nécessiterait une nouvelle décision.
