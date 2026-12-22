# P2.0w/x — Que devient le stop pendant le calcul de C ?

**Le relais local a surveillé l’ancien stop pendant les 90 secondes simulées avant remplacement.** Le calcul incrémental a pris 1,386 s en médiane sur les quatre produits. Ces deux contrôles sont distincts : ils ne démontrent pas encore la disponibilité de la surveillance pendant un calcul concurrent sur machine chargée.

[Modèle](../../models/paper-stop-continuity.md) · [Résultats JSON](evidence-paper-stop-continuity-2026-12-22.json) · [Banc](../../apps/agent/scripts/paper-stop-relay-bench.mjs)

## Relais hors ligne

Le moteur C a produit une position LONG SOL au pas 12 sur des bougies synthétiques. Le banc impose ensuite deux publications à +90 s de deux clôtures successives, des carnets et une révision 13 **simulés**. Le stop initial est 165,189593 USD. Chaque créneau commun ne lit qu’une trame. La frontière à cinq minutes n’est plus un ordre d’arrêt pour ce relais ; elle le reste pour le diagnostic public ponctuel P2.0v, inchangé.

| Cas | Lectures durant le délai | Résultat du relais |
|---|---:|---|
| Remplacement | 18 | Bid 165,354782 au-dessus du stop initial. Contact seulement à +90 s, lors du passage à 165,519972. |
| Franchissement avant publication | 7 | Bid 165,024403 à +30 s. Premier contact conservé avec le stop de la révision 12 malgré le remplacement. |
| Révocation | 18 | Arrêt à +90 s, sans contact ni lecture de la position révoquée. |

Sur les scénarios allant jusqu’à +90 s, 18 créneaux de 5 s et 6 de 15 s entre la clôture incluse et la publication exclue, zéro trou. Le contact simultané des deux cadences est construit sur la grille commune ; ce n’est pas un classement. Une lecture annulée en vol est comptée comme manquée, y compris à égalité d’horodatage : elle ne sera ni réutilisée ni redemandée. Sans nouvelle publication, le banc est borné à deux fenêtres UTC et signale l’épuisement, sans reconduction automatique.

## Coût local du moteur C

Node 22.23.3, une passe chronométrée sur données synthétiques, puis la même passe sans mesure. Les quatre décisions finales sont identiques. Durées des phases mesurées hors construction de la fixture, démarrage de Node, réseau, attente de clôture, stockage et deuxième passe de contrôle.

| Phase | Durée |
|---|---:|
| Validation des fenêtres | 10,70 ms |
| Chargement moteur | 40,86 ms |
| Initialisation, deux fenêtres d’indicateurs par produit | 2,611 s |
| 11 pas suivants, minimum / médiane / maximum | 1,200 / 1,386 / 2,014 s |
| Total des phases sur 12 pas | 18,081 s |

Les indicateurs Tau représentent 99,82 % des durées cumulées des onze incréments ; le traitement du portefeuille prend 1,24 ms en médiane. Un pas incrémental réutilise le livre et calcule les indicateurs sur une fenêtre glissante par produit, pas une simple mise à jour de chaque indicateur en temps constant. Il ne faut pas soustraire ce temps du [délai public de 89,985 s](paper-stop-shadow-2026-12-22.md), qui comprend une attente initiale et des entrées différentes. Onze mesures ne constituent pas une garantie de délai.

## Reproduction et contrôles

```sh
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-stop-continuity
pnpm --filter @dodash/agent exec vitest run scripts/paper-stop-continuity.test.mjs scripts/paper-stop-shadow-book.test.mjs
node apps/agent/scripts/paper-stop-relay-bench.mjs
```

- V1 — [Résolveur](../../models/paper-stop-continuity.test.ts) : LONG/SHORT, publications, profondeur, horloges, expiration et refus.
- V2 — [Parité XState](../../models/paper-stop-continuity.machine.test.ts) et [lectures](../../apps/agent/scripts/paper-stop-continuity.test.mjs) : arrêt, remise à zéro, créneau partagé, lecteur bloqué, révocation et réponse tardive. Reproduction identique des trois scénarios à partir de la même protection.
- V3 — [Mesure](../../apps/agent/scripts/paper-stop-shadow-book.test.mjs) : rejet d’une divergence ou durée invalide et tests du moteur. Médiane, extrêmes, somme des phases et contacts recalculés indépendamment. Les chronométrages varient d’un essai à l’autre.

Avant une campagne, tester les lectures en temps réel simulé sur une boucle indépendante du calcul C, mesurer les retards et pertes de créneaux et vérifier l’arrêt. Aucune collecte, activation ou modification des stratégies dans cet essai.
