# P2.1d — Observation BTC sur carnets publics, 22 décembre 2026

**Le portefeuille C reconstruit avait une position BTC protégée à 20:00 UTC.** Les douze carnets reçus ont fourni douze observations à 5 s et quatre à 15 s, sans trou ni contact avec le stop. `CENSORED` signifie que la surveillance a pris fin sans observer la suite de la position. Il n’y a ni prix de sortie rapide, ni comparaison de rendement, ni preuve de l’absence de franchissement entre les relevés.

[Protocole](../../models/paper-stop-pilot.md) · [Revue](../../models/paper-stop-pilot.review.md) · [Résultat JSON](evidence-paper-stop-pilot-2026-12-22.json) · [Source publique Hyperliquid](https://api.hyperliquid.xyz/info)

## Essai unique

Le [moteur C](../../apps/agent/scripts/paper-stop-shadow-book.mjs) sous Node 22.23.3 a traité 212 bougies closes par produit (BTC, ETH, SOL et XRP), soit 848 bougies, dont 200 d’échauffement par produit. Les douze pas de cinq minutes sont reconstruits après coup, à partir d’un livre initialement à plat. Ce portefeuille temporaire n’est pas l’un des portefeuilles paper actifs. L’échantillon ne constitue pas une validation financière indépendante.

| Étape | Heure UTC | Durée depuis l’étape précédente |
|---|---|---:|
| Clôture de référence | 20:00:00,000 | — |
| Départ | 20:01:05,051 | 65,051 s |
| Réception des bougies | 20:01:06,629 | 1,578 s |
| Fin du calcul et projection | 20:01:45,448 | 38,819 s |
| Quatre confirmations locales | 20:01:46,510 | 1,062 s |
| Fin de surveillance | 20:02:45,496 | 58,986 s |

Préparation : 40,397 s sur 45 s, marge 4,603 s. Il s’agit du démarrage à froid et du calcul des douze pas, pas du délai d’un pas incrémental. Aucun carnet n’est imputé avant publication. Le délai des quatre confirmations inclut l’ouverture et la vérification des objets locaux, pas un aller-retour vers Cloudflare distant.

Les créneaux calculés à partir de la publication vont de 20:01:50 à 20:02:45 inclus. Ceux de 20:02:00, :15, :30 et :45 sont partagés. Quatre requêtes de bougies et douze de carnet BTC, soit **16 requêtes anonymes**. Aucune lecture pour les trois produits à plat, aucun témoin supplémentaire, aucune relance. Les relais se sont arrêtés sans liquidation.

## Contrôles

- V1 — [Fenêtre UTC et projections](../../models/paper-stop-pilot.test.ts), [refus CLI](../../apps/agent/test/stop-cloud/workerd-pilot.test.mjs). Le binaire de référence est vérifié avant l’appel public ; il correspond au [relais P2.1a](../operations/paper-stop-cloud-2026-12-22.md). Le Worker distant reste privé et dormant.
- V2 — [Tests du pilote](../../apps/agent/test/stop-cloud/pilot.test.mjs), notamment « reserves each frame before reading », « skips missed slots » et « refuses divergent state ». Avec le [banc Miniflare](../../apps/agent/test/stop-cloud/workerd-pilot.mjs) et les réponses injectées, deux lectures pour le cas protégé avec contacts, 48 lectures indépendantes dans le cas à plat. Aucune requête publique durant ces contrôles.
- V3 — Après les lectures, le [contrôle de l’empreinte](../../apps/agent/scripts/paper-stop-shadow.mjs) a reconstruit les douze fenêtres à partir des colonnes reçues et vérifié le SHA-256 des entrées normalisées, sans nouvel appel. Le contrôle Python indépendant du JSON a vérifié la chronologie, les limites, la grille 12/4, les compteurs, le statut et l’empreinte du bundle. Les réponses brutes n’ont pas été conservées : le JSON seul ne permet pas de rejouer les prix. SHA-256 du rapport JSON : `473cfe7af536803a90f297adddec05fc5e9d9eeabe8c7faf876a73e9aa473789`.

L’autorisation ponctuelle est consommée. Aucun déploiement, accès à un compte de trading, ordre ou changement de stratégie. La suite utile sera de suivre une position jusqu’à son règlement C ou une échéance prédéfinie, sans sélectionner la période selon la présence d’un signal.
