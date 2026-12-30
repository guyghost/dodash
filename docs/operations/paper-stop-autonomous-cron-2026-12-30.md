# Pilote C — retrait des deux programmations d’essai Cloudflare

**30 décembre 2026 à 11:02 UTC : quatre listes Cron vides.** Les deux retraits sont vérifiés sur le plan de contrôle. Aucun redéploiement, accès au marché, retrait d’instance ou changement du calendrier. Autorisation ponctuelle [P2.1z10j](../../models/paper-stop-autonomous-release.md) consommée ; [revue](../../models/paper-stop-autonomous-release.review.md). Le pilote reste en veille, sans qualification V7.

## J_REMOTE — chronologie UTC

Après l’[observation initiale](paper-stop-autonomous-standby-2026-12-29.md), le titulaire a confirmé une fenêtre exclusive. Même compte authentifié avec `cf` 1.1.0 et Wrangler 4.173.1. Inventaires et quatre listes confirmés à 10:58:31 et 10:59:15. Vérification immédiate avant chaque retrait, une seule requête opérateur par cible, sans relance.

| Worker privé | Liste initiale | Demande → retour CLI | Deux lectures vides |
|---|---|---|---|
| `dodash-paper-early-x64-control` v6 | `45 13 29 12 *` · [banc](paper-stop-autonomous-x64-receipts-2026-12-29.md) | 10:59:23 → 10:59:26 | 10:59:31 et 10:59:38 |
| `dodash-paper-autonomous` v7 | `14 19 28 12 *` · [sonde](paper-stop-autonomous-shared-2026-12-28.md) | 10:59:47 → 10:59:50 | 10:59:54 et 11:00:05 |

`wrangler triggers deploy` a remplacé chaque liste complète par `triggers.crons: []`, avec `workers_dev: false` et `preview_urls: false` déjà en vigueur. Aucune autre cible. Les deux autres listes (`dodash-paper-early-x64` v6 et `dodash-paper-autonomous-control` v1) étaient déjà vides. Deux contrôles complémentaires sur les **quatre** services à 11:00:56 et 11:02:17 : listes vides, déploiements exclusifs à 100 % identiques. Ce constat ne mesure pas la propagation mondiale.

## Contrôles et écart d’inventaire

- **J_LISTS.** Comparaisons distantes `--dry-run --show-diff` avec `[]` et un singleton explicite. Avant : retrait exact proposé pour `[]`, égalité avec l’horaire de l’essai. Après : égalité avec `[]`, ajout de cet horaire proposé. Aucun horaire témoin réinstallé. Le contrôle opérateur hors dépôt a rejeté paire absente, inversée, double égalité, horaire supplémentaire ou substitué, sortie ambiguë, version et déploiement altérés.
- **J_SEQUENCE.** Refus simulés sans exclusivité, hors ordre, sur autre cible, double tentative ou première tentative sans confirmation. Les marqueurs privés montrent que le deuxième retrait a commencé après la seconde confirmation du premier. Ni compensation ni nouvelle tentative.
- **J_INVENTORY.** La comparaison stricte du compte entier s’est arrêtée après les deux confirmations. Une application hors paper a changé ses seuls compteurs `active/starting` : 0/0 → 2/0, puis 3/1. Les comparaisons en lecture seule ont isolé ces deux champs sur la même application. Les six identités et configurations applicatives et toutes les lignes des applications paper sont identiques. Le contrôle global brut n’est donc pas présenté comme une égalité intégrale.
- À 11:01:15, 24 autres comparaisons concordantes : 46 Workers, 23 namespaces, les quatre déploiements, versions et fiches de service, les deux listes d’instances, les cinq listes d’objets et les trois contrôles R2. Modules conformes aux empreintes publiées du [propriétaire](evidence-paper-stop-autonomous-publish-2026-12-27.json), du [banc](evidence-paper-stop-autonomous-x64-receipts-2026-12-29.json) et du [contrôle](paper-stop-autonomous-standby-2026-12-29.md). Images, liaisons et accès privés inchangés. Aucune référence externe exacte aux quatre Workers ou à leurs espaces dans l’inventaire des Workers ; les noms proches ne suffisent pas.
- Zéro calcul actif ou en démarrage sur les deux propriétaires ; une ligne historique `failed` côté propriétaire v7 et deux sur le banc. Deux objets sur v7, trois par rôle sur le banc, zéro dans les deux espaces du contrôle v1. Comparaison des métadonnées uniquement, pas du contenu SQLite. R2 dédié toujours vide, domaine géré désactivé et aucun domaine personnalisé.

**Vérifications locales.** 1 930 tests modèles, 53 tests ciblés de configuration et préparation, puis deux tests de veille rejoués avec `PAPER_EARLY_CROSS_CHECK=1` dont la double compilation optionnelle. Les vérifications d’exploitation et le [retrait des anciennes instances](paper-stop-autonomous-retirement-2026-12-27.md) restent distincts. Aucune ancienne session supprimée.
