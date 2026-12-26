# P2.1y2 — Surveillance des stops : essai privé Cloudflare

26 décembre 2026 · [Protocole](../../models/paper-stop-market-clock-remote.md) · [Revue](../../models/paper-stop-market-clock-remote.review.md) · [Mesures](evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json)

**MATCH sur l’essai synthétique.** Les 120 lectures, les 249 accusés et la vente simulée sont confirmés. Le banc est revenu en veille. Le résultat ne mesure ni la rentabilité ni la tenue de la cadence pendant une journée de marché. Le paper trading autonome reste désactivé.

## Ce qui a changé

[L’essai précédent](paper-stop-market-clock-remote-2026-12-26.md) reste `EXPIRED / UNVERIFIED`. Sa vente et ses 248 synchronisations n’établissent ni la réception du dernier accusé ni la durée du rejeu. [P2.1y2](../../models/paper-stop-market-clock-remote.md) utilise un nouvel objet et une image distincte. Le [superviseur](../../apps/agent/scripts/paper-stop-market-clock-checkpoint.mjs) lance un [processus indépendant](../../apps/agent/scripts/paper-stop-market-clock-checkpoint-child.mjs) dès réception de l’accusé 2. Il recalcule C1 à C12 pendant la surveillance. L’accusé 248 fige la publication de C14 ; le vérificateur doit retrouver C13 et C14, les carnets, la vente et le rejet des effets concurrents avant d’autoriser `VERIFIED`. L’accusé 249 précède le scellement. Le [témoin](../../apps/agent/test/stop-container/clock-remote-witness.mjs) est écrit dans la même transaction que `SEALED`. Aucun délai supplémentaire, aucun renvoi.

## V4 et V5 — Vérifications locales

- **V4, transitions.** [Parité acteur/réducteur](../../models/paper-stop-market-clock-remote.machine.test.ts) : `matches the pure reducer through duplicate ticks…` pour les deux profils. [Identités et limites](../../models/paper-stop-market-clock-remote.test.ts) : `rejects crossed modes…`, `keeps WALL…`, `needs both checkpoint and cleared alarm…`. [Rejeu](../../models/paper-stop-autonomous-replay.test.ts) : `rejects early catch-up…` et `halts on process loss or STOP…`.
- **V4, intégrité.** [Processus isolé](../../apps/agent/scripts/paper-stop-market-clock-checkpoint-child.test.mjs) : `refuses a rewritten prefix after CHECKPOINT` et `rejects … in the frozen suffix`. [Supervision](../../apps/agent/scripts/paper-stop-market-clock-checkpoint.test.mjs) : accusé manquant, étranger, futur ou expiré, `STOP during OPEN`. [Cas tronqué](../../apps/agent/scripts/paper-stop-autonomous-replay.test.mjs) : `never with a PUBLISH-only ending`, trou et vente omise.
- **V5, transport.** `observes while the isolated prefix runs…` compare le résultat au rejeu froid. [Serveur](../../apps/agent/test/stop-container/clock-cloud-server-checkpoint.test.mjs) : `only the last confirmed seal carries proof`. [Worker](../../apps/agent/test/stop-container/clock-remote-worker.test.mjs) : perte de l’accusé 249, transaction annulée et séparation des versions. [Double lecture](../../apps/agent/test/stop-container/clock-remote-export-checkpoint.test.mjs) : `rejects … in SQLite` couvre notamment veto tardif et alarme absente ou active ; `neither a stale pair…` refuse un export prématuré. [Pagination](../../apps/agent/test/stop-container/clock-remote-export.test.mjs), [image](../../apps/agent/test/stop-container/clock-remote-context.test.mjs) et [veille](../../apps/agent/test/stop-container/clock-remote-config.test.mjs) contrôlées.
- **Plateformes.** Les premiers essais injectés ont refusé des variables ajoutées malgré un environnement vide : `__CF_USER_TEXT_ENCODING` sur Darwin et `UV_USE_IO_URING=0` sur Linux. Seules ces exceptions par plateforme sont admises ; écriture interdite. L’image corrigée Linux x64 sans réseau a passé les six phases et les 120 lectures. Une répétition Miniflare à réponses historiques et heures simulées a confirmé 502 transitions, pas un résultat distant. Aucun nouvel essai mural local.
- **Régression.** Un premier passage avec Docker en parallèle a dépassé les 180 s de préparation de `paper-stop-market-window-engine`. Suite complète sans Docker concurrent, quatre processus Vitest au plus : 20/20 tâches, 1 769 tests modèles, 1 871 agent (27 ignorés), 319 backtest. `pnpm check` 20/20, deux avertissements CSS existants au lint, analyse de secrets sans détection. Audit des dépendances de production : 4 faibles, 21 modérées, aucune élevée ou critique.

## Déploiement et budget

Un seul Cron à M = 16:21 UTC le 26 décembre 2026. Worker privé 19 → 20 à 100 %, aucune URL ni prévisualisation. Publication terminée 24 min 8,615 s avant M, image propagée 23 min 41,748 s avant M. Une `standard-2` maximum, Linux amd64, Node 22.23.3 non privilégié, SSH et Internet désactivés. Cloudflare projette la référence d’image de l’application sur les sept instances inactives ; leurs identités et statuts n’ont pas changé. Les références d’image affichées ne suffisent donc pas à établir une exécution.

Démarrage avant M+60 s, 30 contrôles de santé au plus, 250 POST au plus. Inactivité limitée à 270 s, arrêt interne à 775 s puis arrêt forcé après 2 s. Travail avant M+810 s, RPC bornée à M+825 s, veto de secours sous 12 s, fermeture avant M+840 s. Le repli indépendant est préparé avant publication. T désigne la clôture fictive de C12, pas la minute M ; les 120 créneaux vont de T+75 s à T+670 s.

Forfait Workers Paid en USD, capacité disponible vérifiée avant publication, aucune modification du forfait. Limites consultées le 26 décembre 2026 : [Cron](https://developers.cloudflare.com/workers/platform/limits/) de 15 min et [Durable Object](https://developers.cloudflare.com/durable-objects/platform/limits/) de 30 s de CPU actif par invocation par défaut. À plein CPU sur 840 s, [conteneur](https://developers.cloudflare.com/containers/pricing/) `840 × (0,000020 + 6 × 0,0000025 + 12 × 0,00000007)` ≈ 0,030106 USD et [objet durable](https://developers.cloudflare.com/durable-objects/platform/pricing/) `840 × 0,125 × 12,50 / 1 000 000` ≈ 0,001313 USD. Estimations avant franchises et arrondis, hors Worker, requêtes, stockage, trafic et journaux. Les transitions ne sont pas un décompte des opérations SQL facturées.

## V6 — Essai unique sur Cloudflare

| Étape | Temps depuis M |
|---|---:|
| Heure du déclenchement fournie par Cloudflare / admission Cron | 53,000 / 53,326 s |
| Réservation / démarrage demandé / `READY` | 53,833 / 53,845 / 56,835 s |
| Accusé 2 et ouverture du vérificateur | 103,094 s |
| Point C12 recalculé | 146,007 s |
| Accusé 248 / gel de C14 | 706,993 / 707,000 s |
| Rejeu terminé / accusé 249 | 714,379 / 714,992 s |
| `SEALED` / `STOPPED` | 716,022 / 719,807 s |
| Réponse `RECORDED` au Cron | 720,048 s |

Le calcul indépendant de C1 à C12 a duré **42,913 s** pendant la surveillance. Le suffixe après gel a pris **7,379 s**. Le scellement a précédé la limite de travail de 93,978 s et la confirmation de destruction a précédé la limite de fermeture de 120,193 s. Ce sont les marges de cette exécution, pas un gain mesuré par rapport à l’essai expiré.

### Marché fictif et règlement

- 120 réservations et 120 lectures, 58 sous C12 et 62 sous C13. Départ médian à +177 ms, pire départ et pire réception à +378 ms au créneau T+660 s. Marge minimale de départ **122 ms** sur 500 ms. Intervalles observés : 4,795 à 5,195 s, médiane 5 s. Écart maximal entre temps monotone et civil : 1 ms. Les carnets sont synthétiques : aucune mesure de latence d’une place de marché.
- C13 confirmée à D+64,095 s, C14 à D+77,315 s, soit 45,905 s et 32,685 s de marge. Une lecture pendant le calcul natif de C13 ; trois pendant l’attente de C14, aucune pendant ses 4,462 s de calcul natif. L’attente volontaire de C14 a duré 12,003 s.
- Un seul contact à T+670 s, trame 246. Réception à +175 ms, confirmation à +352 ms, soit 6,441 s avant livraison de C14. Vente simulée de 5,18376607 SOL : 1 à 165 USD, solde à 164 USD. Prix moyen 164,19290994 USD, frais de 6 pb une seule fois (0,51068258 USD). Recalcul décimal indépendant à 10⁻⁹ USD près, incluant trésorerie, commissions et résultat. Les effets financiers de C14 calculés sur l’ancien parent sont rejetés ; pas de réouverture, exposition finale nulle sur les quatre produits.
- 249 accusés reçus, dont 990 ms pour le préfixe. Hors préfixe : médiane 165 ms et 95ᵉ percentile 175 ms. Deux publications, puis `VERIFIED` et scellement. La somme des temps d’accusé (42,293 s) est incluse dans l’exécution, pas à ajouter à sa durée.

### Arrêt et audit

Le repli a démarré à 16:33:01 UTC. Version 21 sans cible à 16:33:16, image initiale propagée à 16:33:59. L’inspection intermédiaire montrait encore la référence d’essai, pas une instance active. Le journal de publication sans cible et la version exclusive confirment le retrait du Cron ; pas de liste indépendante des horaires via cette CLI. Aucune URL, huit instances inactives, sept bases antérieures inchangées octet pour octet et 41 autres Workers inchangés. Les statuts d’instance donnent 663,896 s en marche, soit environ 0,023794 USD à plein CPU pour le seul conteneur. Traces CPU / temps écoulé : RPC 4 580 / 666 398 ms, Cron 1 / 666 717 ms ; les intervalles se recouvrent.

Arrêt constaté à 16:33:31,516 UTC. Les deux seuls téléchargements du nouvel objet ont commencé à 17:06:23,081 et 17:06:30,488 UTC, après vérification de la veille, plus de 120 s après l’arrêt et après la fenêtre de veto. Les deux fichiers distincts de 2 019 328 octets sont identiques. Quatre événements de contrôle, aucun veto, `STOPPED` sans alarme et clé 1 de `_cf_METADATA` explicitement `NULL`. Témoin de 683 octets lié au déploiement, au démarrage et aux accusés 2, 248 et 249.

**Audit `MATCH`.** Les deux lectures du journal redonnent 22 pages chacune, maximum 483 892 octets par page et 2 222 675 octets utiles. Le rejeu froid complet depuis les sources, sans réutiliser le point C12, donne `PASS`. Le contrôle séparé Python/SQLite et Decimal reconstitue 248 événements économiques, 502 racines du journal de transport, 511 fragments, la vente unique et les chronologies. La seconde reconstruction par [l’audit](../../apps/agent/test/stop-container/clock-remote-audit.mjs) retrouve la même trace et les mêmes deux lectures. Le [modèle](../../models/paper-stop-market-clock-remote.ts) conclut `MATCH` avec les confirmations indépendantes de vente, de chronologie et de veille.

## Reproduction hors ligne

Les [mesures expurgées](evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json) ne suffisent pas à rejouer le journal. Conserver hors Git les deux téléchargements SQLite et `target.json` (fichiers distincts en mode 0600, sans fichiers annexes). Cible attendue : `at`, `version`, `image` épinglée, `stoppedAt`, `firstAt`, `secondAt`, heures en millisecondes UTC observées par l’opérateur. La pagination est locale, après téléchargement des bases complètes. Répertoire de destination neuf.

```sh
umask 077
pnpm --filter @dodash/models build
node --no-experimental-fetch apps/agent/test/stop-container/clock-remote-bench.mjs \
  --checkpoint "$private/target.json" "$private/1.sqlite" "$private/2.sqlite" "$private/new"
```

La [CLI](../../apps/agent/test/stop-container/clock-remote-bench.mjs) seule doit afficher `PASS` pour le rejeu et `UNVERIFIED` pour le verdict : elle ne vérifie pas la veille du service ni la comptabilité indépendante. Ne pas remplacer un fichier manquant par une copie, ni forcer les indicateurs externes.

## Portée pour le pilote

La chaîne technique est qualifiée sur ce scénario uniquement. [L’admission autonome](../../models/paper-stop-autonomous-admission.ts) reste fermée. `prepare` sans dossier privé donne `DISABLED / NOT_AUTHORIZED / UNVERIFIED`. Prochaine étape : lier la preuve distante au manifeste de l’artefact candidat et vérifier sur cible la parité numérique, la veille avec alerte, le STOP durable et le budget partagé. L’artefact et l’autorisation humaine exclusive complètent les six attestations. Le [pilote du 31 janvier](paper-stop-autonomous-2026-12-26.md) n’est pas réservé ; arbitrage avec `STOP_DAY` obligatoire. Aucun ordre réel, aucun lancement autonome, aucune relance.
