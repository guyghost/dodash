# P2.1b — Reprise du portefeuille C et livraison des protections

**Résultat local : 13 pas identiques au calcul sans interruption, 16 publications distinctes, aucun doublon.** Deux redémarrages de Node et de workerd. Le [relais privé P2.1a](paper-stop-cloud-2026-12-22.md) reste dormant. Ni appel distant ni changement des portefeuilles actifs.

[Protocole](../../models/paper-stop-delivery.md) · [Revue](../../models/paper-stop-delivery.review.md) · [Résultats détaillés](../analysis/evidence-paper-stop-delivery-2026-12-22.json)

## Ce que l’essai vérifie

- **V1 — Décision.** Le cœur et la machine XState imposent la grille, l’ordre BTC, ETH, SOL, XRP, les empreintes et les séquences. Un accusé identique est sans effet ; une divergence interdit la suite. STOP est persistant.
- **V2 — Économie.** Le vrai moteur C traite des bougies synthétiques. SQLite enregistre dans une seule transaction le livre complet, les décisions, opérations, omissions et les projections à livrer. Une intention LIMIT SOL survit au premier arrêt. Elle est exécutée une seule fois à la révision 12, avec protection LONG ; la position est fermée à la révision 13. Les treize pas restaurés sont identiques au calcul continu. Tests négatifs : création sur fichier existant, conflit d’écriture, annulation transactionnelle et corruption.
- **V3 — Livraison.** Seules les projections de position et de stop (ou `null`) passent par RPC local à partir de la révision 10, à clôture +90 s simulées. Les quatre objets SQLite sont distincts. Aucune transaction distribuée n’est supposée. Un autre journal en retard face aux objets déjà avancés est refusé avant écriture.

| Processus | Calcul | Écritures RPC | État à la sortie |
|---|---|---:|---|
| 1 | 1–11 | 4 | Révision 11 persistée, rien envoyé pour cette révision |
| 2 | 12 | 7 | Révision 11 livrée ; BTC et ETH confirmés pour 12, réponse SOL perdue après écriture |
| 3 | 13 | 5 | SOL reconnu sans renvoi, XRP livré pour 12 puis quatre envois pour 13 |

Chaque objet termine à la séquence 4. Les deux essais (Node 22.23.3 et 22.23.1) diffèrent uniquement par le champ `node`. Les 13 empreintes de livre et la chaîne finale ont aussi été recalculées depuis une autre exécution du moteur : `083d0c05f6284732cc71d39c7d63e2fff8c8d79f2f540ce1f3f31d0c333701aa`.

## Reproduction locale

Depuis la racine, avec Node 22, les dépendances verrouillées installées et le commit `b707ce232f0bbfb0c93a84d5c0c749dd6dc72610` disponible :

```sh
pnpm --filter @dodash/models build
bash apps/agent/test/stop-cloud/build-delivery-reference.sh
```

Le script reconstruit le relais historique dans un répertoire temporaire (`--dry-run --no-provision`), puis lance le [banc local](../../apps/agent/test/stop-cloud/workerd-delivery.mjs). Le manifeste et le SHA-256 du Worker publié (`c613931b1e81825244b966a6e53930896cf33438989a0a8b6355a99e72f2f32e`) sont obligatoires. La compilation courante inclut les nouveaux exports des modèles et produit un binaire différent, effectivement refusé. Aucun déploiement n’est nécessaire.

## Limites

Un seul producteur, aucun carnet ni autre événement concurrent : c’est ce qui permet de comparer l’état complet de chaque objet. Avant d’ajouter des lectures de marché, distinguer la confirmation d’une publication des observations intervenues depuis. Une liaison distante nécessitera aussi une revue de l’accès privé, de l’heure de réception et du budget. Les conditions de la [campagne](../analysis/paper-stop-campaign-2026-12-22.md) restent à satisfaire. Aucun gain financier ni délai de livraison réel n’est mesuré.
