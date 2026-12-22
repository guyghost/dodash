# P2.1c — Carnets et protections C, 22 décembre 2026

**Résultat technique :** la reprise conserve le premier contact malgré les lectures intercalées entre deux publications. **Résultat financier :** aucune mesure de marché appariée. Le scénario de rebond illustre pourquoi un contact plus précoce ne garantit pas une meilleure sortie.

[Protocole](../../models/paper-stop-feed.md) · [Revue](../../models/paper-stop-feed.review.md) · [Résultats JSON](evidence-paper-stop-feed-2026-12-22.json) · [Référence C](../operations/paper-stop-delivery-2026-12-22.md)

## SOL synthétique : un rebond entre deux observations

Le moteur C traite 13 bougies de décision synthétiques. Entrée LONG de 5,183766 SOL à 166,015625 $, stop à 165,189593 $, sortie C à 163,248594 $. La publication simulée intervient 90 s après l’entrée. La première lecture partagée ne franchit pas le stop. Le bid passe ensuite 0,50 $ sous le stop, puis remonte à 0,10 $ sous celui-ci. Les prix sont imposés par le scénario, sans consulter le règlement futur.

| Mesure indicative | FAST_5 | FAST_15 |
|---|---:|---:|
| Premier carnet en contact reçu depuis la publication | 5,15 s | 15,15 s |
| Meilleur bid ($) | 164,6896 | 165,0896 |
| Prix moyen sur toute la quantité ($) | 164,6773 | 165,0773 |
| Écart défavorable au stop (pb) | 31,01 | 6,80 |
| Coût de profondeur ($) | 0,0637 | 0,0637 |
| Net simulé après frais ($) | −7,54 | −5,46 |
| Écart au net C de −14,94 $ | +7,40 $ | +9,47 $ |

FAST_5 observe le contact 10 s avant FAST_15, mais aurait perdu 2,07 $ de plus dans cette trajectoire. Ce délai sépare deux réceptions, pas le franchissement réel et sa détection. La quantité est répartie entre 2 SOL au bid et le solde 0,02 $ plus bas. Contrôle indépendant en Python : produit de vente × (1 − 0,0006) − coût brut d’entrée − commission d’entrée. La référence utilise les deux règlements C et leurs commissions. Aucune hypothèse de réinvestissement ni d’exécution garantie.

**Témoin sans contact :** 60 lectures dont 20 partagées, aucune lacune, aucune paire chiffrable. Les écarts restent `null`. Le relais surveille jusqu’à la publication suivante ; une réception à partir du règlement C ne peut contribuer à un gain estimé.

## Reprise et contrôles

- **V1** — [Cœur](../../models/paper-stop-feed.test.ts), [acteur](../../models/paper-stop-feed.machine.test.ts) (« rejoue les publications et les lectures intercalées »), [calculs](../../models/paper-stop-feed-metrics.test.ts) et [transport](../../apps/agent/test/stop-cloud/feed.test.mjs) : chronologie, signes LONG/SHORT, profondeur, trous, réservation préalable, 429 et perte de réponse sans relance.
- **V2** — [Banc local](../../apps/agent/test/stop-cloud/workerd-feed.mjs) : dans chaque scénario, réouverture des deux journaux Node et redémarrage de workerd après la deuxième lecture. Une réponse de publication SOL perdue à la révision 13 est rapprochée sans renvoi. 16 publications uniques, aucun créneau dupliqué. Pour SOL, 4 publications + 2 événements par lecture donnent les séquences RPC 10 (3 lectures) et 124 (60). Même empreinte économique que P2.1b. Le [journal](../../apps/agent/test/stop-cloud/feed-storage.test.mjs) refuse les altérations ; le test « same RPC sequence with divergent counters » refuse un état distant incohérent. Le parcours P2.1b sans lecture reproduit son JSON à l’identique.
- **V3** — [Relecture hors ligne](../../apps/agent/test/stop-cloud/feed-archive.test.mjs) : les 48 réponses publiques BTC, ETH, SOL et XRP du [21 décembre](paper-stop-market-2026-12-21.md) conservent leurs horaires et reproduisent le rapport initial. Aucun de ces prix n’alimente la position synthétique. Le second essai synthétique avec perte d’accusé conserve tous les prix et compteurs du premier.

## Reproduction

Depuis la racine avec Node 22 et les [prérequis du relais historique](../operations/paper-stop-delivery-2026-12-22.md) :

```sh
pnpm --filter @dodash/models build
bash apps/agent/test/stop-cloud/build-delivery-reference.sh feed
node apps/agent/test/stop-cloud/feed-archive.mjs
```

La compilation temporaire vérifie le manifeste et l’empreinte du Worker P2.1a. Aucune publication Cloudflare ni lecture de marché. Un seul producteur séquentiel ; ni le délai réseau actuel ni la concurrence distante ne sont validés. Les portefeuilles actifs et les conditions d’activation restent inchangés.
