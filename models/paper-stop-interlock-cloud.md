# P2.1m — Protection SOL pendant une requête C sur Cloudflare

Statut : normatif (2026-12-25), sous réserve de validation humaine. Essai privé synthétique unique.

## Constat

[Le banc local](../docs/operations/paper-stop-interlock-2026-12-25.md) prouve la priorité d’une clôture simulée. [La reprise distante](../docs/operations/paper-stop-restore-alarm-2026-12-24.md) ne lit la protection qu’avant et après le calcul. Vérifier si le Durable Object peut réellement persister le contact pendant une requête au conteneur, sans retarder la réception pour fabriquer la preuve.

## Résolution pure et effets

Conserver les machines XState [reprise](paper-stop-restore.md) et [projection](paper-stop-interlock.md). Aucune troisième autorité économique. `resolveInterlockTrial(trace)` → `MATCH | NO_OVERLAP | INVALID_TRACE` : diagnostic pur, jamais un déclencheur. Distinguer strictement le verdict de reprise de celui de concurrence.

1. Mode dédié, objet neuf `P2.1m-v1`, minute UTC T du 25 décembre 2026 uniquement. Réutiliser les gardes de P2.1k3 paramétrées par jour sans élargir les modes antérieurs. Cron sans retry → réservation, calcul et publication 12, arrêt, alarme unique à STOPPED_12 + 120 s. Même garde de première livraison et fenêtre de 60 s ; reprise incertaine sans renvoi. Au réveil, relire et valider le journal, l’instantané et la preuve 12, réserver 13.
2. Avant le POST 13, synchroniser deux projections isolées `crossing` et `control`, chacune avec `PUBLISH` (SOL LONG de la preuve 12), `BEGIN` et jeton. Grille synthétique identique au banc local : publication à close13−1 ms, réservation au close13, carnet du premier créneau à +30 ms de réception, publication du résultat à +3 000 ms. Horloge murale distincte.
3. Lancer le POST 13 une seule fois. Observer immédiatement la résolution ou le rejet HTTP sans attendre les projections. En parallèle, après 250 ms de minuterie locale au Durable Object, injecter un `BOOK` par projection (bid 165 ou 166 USD, ask +1, taille 10). Rejouer depuis SQLite, persister les deux projections et l’unique sortie éventuelle dans une transaction synchrone puis attendre `storage.sync()`. Tracer en ms UTC le départ POST, le début de traitement des carnets, la confirmation de synchronisation et la première réception des en-têtes. Ne pas bloquer le traitement HTTP. Attendre la fin des deux branches avant application du résultat ; annuler la minuterie en cas d’abandon, aucun travail différé après clôture du banc.
4. Revalider la réponse et la sauvegarde C 13. Relire les projections, présenter `RESULT` avec le jeton initial. La clôture reste stable sans écriture de sortie supplémentaire ; le témoin accepte 13 à plat. Stocker la preuve temporelle et le diagnostic séparément du journal C. Après destruction, exiger aussi le verdict terminal de reprise `MATCH`. Toute erreur → échec ou preuve incomplète, aucune répétition. Les transitions `failed`, `halted`, `closed` et `flat` restent stables, sans RESET dans ce banc.

## Invariants

1. `MATCH` seulement si les deux projections correspondent au rejeu attendu (3 et 4 transitions, 1 et 0 sortie), les horloges sont entières sûres, `post + 250 ≤ début ≤ sync < en-têtes`. Égalité ou réponse plus rapide → `NO_OVERLAP` si le reste est conforme. Donnée manquante, incohérente, mauvaise identité, état ou sortie → `INVALID_TRACE`. Comparer les journaux à l’export indépendamment. Ne pas inférer une instruction CPU simultanée, une cadence tenue en continu ou une exécution réelle.
2. Aucun accès marché, ordre, solde, frais, service public, nouvelle image ni hausse de capacité. Même service privé, une instance maximum, deux démarrages au plus de cinq minutes chacun, Internet du conteneur désactivé. Les quatre objets antérieurs restent intacts. Pas de modification du pilote ni d’activation continue.
3. Après autorisation, un seul créneau avec ≥20 min de marge après déploiement. Retirer Cron et admissions à la fin ou à expiration, même en échec. Contrôler absence d’URL et d’instance active. Aucune réutilisation de créneau ou sauvegarde antérieure, pas de réarmement automatique.

## Vérification requise

- V1 — bornes temporelles, identité, altérations des projections, fermeture unique, témoin et non-régression des gardes historiques.
- V2 — Worker et SQLite simulés : en-têtes rapides, lents, rejet, doublons, rollback, corruption, panne de synchronisation, arrêt, absence de renvoi. Répétition locale sous workerd avec transport simulé, vérification des modes armé et dormant.
- V3 — si autorisé, rapprocher traces et deux exports SQLite stabilisés, contrôler les six transitions C, les deux empreintes et processus, les deux projections et l’unique sortie, l’intégrité des témoins antérieurs et la fermeture. Rapport français, limites et régressions.
