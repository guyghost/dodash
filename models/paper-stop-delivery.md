# P2.1b — Livre C durable et livraison privée des protections

Statut : normatif (2026-12-22). Intégration locale Node 22 → RPC Miniflare du [relais P2.1a](paper-stop-cloud.md), sans activation distante.

## Constat

La première projection C de P2.1a est suivie de trois remplacements construits. Le [moteur incrémental](paper-abc-continuous.md) renvoie un livre complet à chaque pas. Sauvegarder seulement la position perdrait notamment l’intention passive en attente. Quatre requêtes indépendantes ne constituent pas une transaction distribuée. Un accusé perdu ne prouve pas l’absence d’écriture.

## Résolution pure et XState v5

`resolvePaperStopDelivery(state,event) → state` et `paperStopDeliveryMachine`. Session technique locale unique, bras C et paramètres P1.7c figés, ordre BTC/ETH/SOL/XRP-USD. Douze pas de la fixture P2.0v puis treizième bougie de retournement synthétique. Calcul réel de chaque pas, quatre dernières clôtures (révisions 10 à 13) livrées sur des journaux P2.1a vierges. Horloge injectée, publication simulée à clôture +90 s ; aucune donnée prospective.

- `idle + START` → `ready` pour la première clôture UTC de la fixture. `ready + COMMIT` valide la révision suivante, grille 5 minutes, identité, empreinte du livre et lien au précédent, et à partir de 10 les quatre projections complètes. Révisions 1–9 : `ready` sans livraison. Révisions 10–13 : `pending`. Aucun pas économique supplémentaire avant quatre confirmations.
- `pending + ACK` : uniquement le prochain produit, même révision, empreinte de publication et séquence distante attendues. Confirmer après comparaison du cliché RPC complet avec l’état attendu par le modèle du relais. Le quatrième accusé → `ready`, ou `ended` après 13 ; `ended` signifie livré, pas une liquidation ni la fin d’une campagne. Doublon strict déjà confirmé sans effet ; divergence → `failed`.
- À la reprise, lire avant toute écriture : si le journal distant correspond exactement au préfixe confirmé, transmettre une seule fois par `append(seq+1,PUBLISH)` ; s’il correspond au préfixe plus la publication non confirmée, acquitter sans renvoyer. Tout autre état, STOP, révision ou séquence inattendue : refuser, ne jamais écraser. Une réponse incertaine laisse `pending` durable sans relance automatique ; seule une reprise explicite rapproche à nouveau. `STOP` prioritaire → `halted`, `FAIL` ou incohérence → `failed`. Veto stables jusqu’à `RESET` hors journal, sans réutilisation. Codes fermés.

## Effets et invariants

1. SQLite Node local séparé, création exclusive. Transaction unique par pas pour le livre `PaperAbcBook` complet (bougies glissantes, quatre poches, indicateurs, cash, positions, frais, risque, réservations, protections, exposition), décisions, opérations, omissions et file des projections. Contrôler identité, grille, continuité et concordance décision/livre ; aucune publication d’un pas invalide. Écritures conditionnelles au préfixe courant, journal vérifié et empreintes chaînées à la réouverture ; refus d’un fichier étranger ou altéré. Aucune transaction ouverte durant un appel RPC.
2. Reprise depuis le dernier livre persisté, sans recalcul des pas validés. Conserver les protections ou `null` des quatre produits ; une intention passive n’est pas une position. Seule la projection minimale `PUBLISH` de P2.1a traverse la liaison. Reconstituer le préfixe attendu par produit ; aucun autre producteur, carnet, requête HTTP, temporisateur ou effet de marché dans cet essai. Un produit confirmé ne doit pas être publié de nouveau. Une livraison partielle est visible, jamais déclarée complète.
3. Ne pas modifier le Worker privé, les portefeuilles actifs, les validations réservées ou l’oracle numérique. Vérifier l’empreinte du bundle P2.1a avant le test. Le transport est injecté sous Miniflare, pas une liaison entre la machine locale et le compte Cloudflare. Une liaison distante exige une revue distincte de l’accès privé, de l’horodatage de réception et du budget. Aucun déploiement, secret ou ordre.

## Vérification requise

- V1 — parité acteur/cœur, grille et produits, faux accusé, divergence, doublon, séquence, fin et STOP.
- V2 — comparer les treize pas à une exécution ininterrompue, redémarrer avec une intention passive durable, vérifier exécution unique et projections issues du livre. Tester conflit, rejet ou annulation transactionnelle, corruption et refus d’écrasement.
- V3 — sur le bundle local exact, simuler une livraison partielle et la perte d’une confirmation après écriture distante, redémarrer Node et workerd, rapprocher les seize publications avec quatre événements par produit et aucun doublon. Contrôle négatif sur état distant divergent. Régressions et compte rendu, sans conclure sur la rentabilité.
