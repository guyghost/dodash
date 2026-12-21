# P2.0s — Une minute de carnets publics, deux cadences de lecture

**48 carnets valides, aucun ordre.** Le 21 décembre 2026 de 10:15:00 à 10:15:55 UTC, les quantités fictives trouvent assez de profondeur affichée des deux côtés dans les 48 instantanés. Sur XRP, observer cinq secondes plus tôt n'aurait pas amélioré le prix affiché. Cette minute ne permet ni de sélectionner une fréquence ni de confirmer le gain théorique de [P2.0q](paper-stop-overshoot-2026-12-20.md).

## Lecture publique et qualité des données

[Instantanés L2 Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint#l2-book-snapshot), jusqu'à 20 niveaux par côté, précision par défaut. Un lot de quatre appels toutes les cinq secondes, poids total 96 sur [1 200 par minute par IP, partagés](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits). La grille à quinze secondes réutilise les créneaux 0, 15, 30 et 45 s. Il ne s'agit pas de deux captures distinctes. Aucun accès aux comptes, au pilote ou aux campagnes réservées.

| Actif | Taille USD | Quantité indicative | Spread médian 5 s / 15 s (pb) | Aller-retour médian 5 s / 15 s (ms) | Écart maximal au milieu (pb) |
|---|---:|---:|---:|---:|---:|
| BTC | 659,26 | 0,014582 | 0,221 / 0,221 | 477 / 546,5 | 0,674 |
| ETH | 571,69 | 0,382798 | 0,670 / 0,670 | 456 / 511,5 | 0,670 |
| SOL | 499,67 | 8,617600 | 0,172 / 0,172 | 468,5 / 541,5 | 1,028 |
| XRP | 539,40 | 709,023154 | 0,131 / 0,131 | 470 / 538,5 | 0,837 |

Taille = médiane des [notionnels d'ouverture de C](evidence-paper-risk-allocation-audit-2026-12-20.json) au centime. Quantité figée à partir du milieu initial, sans arrondi au pas d'ordre. Pour chaque carnet, vente sur les bids et achat sur les asks, en consommant les prix successifs jusqu'à la quantité demandée. **9 des 96 estimations** nécessitent plus que le premier niveau. La dernière colonne mesure le maximum de `abs(VWAP − milieu) / milieu × 10 000` sur les 24 estimations par actif, hors commission, pas la distance au stop. La profondeur peut disparaître avant toute exécution.

Sur les 48 lectures, durée côté client entre départ et décodage : 406 à 891 ms, médiane 470 ms. Âge apparent du carnet à réception : 421 à 894 ms, médiane 663,5 ms, sous réserve de synchronisation des horloges. Le retard du départ par rapport au créneau atteint 54 ms. Dans les contacts P2.0r, `roundTripMs` inclut ce retard, contrairement à `rttMs` dans la série. Le sous-échantillon à quinze secondes ne mesure pas la latence qu'aurait un autre transport. Aucune latence d'ordre mesurée.

## Contacts fictifs, pas de positions réelles

Pour chaque actif, deux sondes LONG/SHORT à 5 pb sous/au-dessus du milieu initial. **Ce ne sont pas les paramètres de C.** Le premier carnet fixe le seuil : 11 lectures suivantes possibles à 5 s, trois à 15 s. Les acteurs s'arrêtent sur le premier contact pour chaque sens, la mesure de profondeur continue indépendamment. `HALT` termine l'essai sans fausse clôture à cinq minutes. Aucun résultat net de transaction.

| Sonde LONG | Seuil | Contact à 5 s : créneau, VWAP, écart adverse | Contact à 15 s |
|---|---:|---|---|
| XRP | 0,7603846175 | +40 s, 0,76024133, 1,884 pb | +45 s, 0,76027000, 1,507 pb |
| ETH | 1 492,703275 | +50 s, 1 492,70, 0,022 pb | Aucun avant la fin |

Sur XRP, le prix de vente affiché au second contact est supérieur d'environ 0,02 USD pour la quantité entière. Sur ETH, le bid reste sous le seuil à +55 s ; la lecture suivante de la grille lente, à +60 s, est hors échantillon. **Impossible de conclure à une excursion manquée suivie d'un rebond.** Aucun contact BTC ou SOL, ni SHORT sur les quatre actifs. Un carnet échantillonné ne donne pas le premier instant réel de franchissement.

## Vérifications et reproduction sans réseau

- V1 : [validation et calculs](../../models/paper-stop-market.test.ts) — identité, format L2, horloges, limites, spread, deux sens et profondeur insuffisante.
- V2 : [tests du banc](../../apps/agent/scripts/paper-stop-market.test.mjs) — transport injecté, 48 appels, grille, démarrage tardif, défaut de référence, erreurs, 429 et intégrité temporelle.
- V3 : [capture et résultats](evidence-paper-stop-market-2026-12-21.json), relecture identique et recalcul Python des spreads, profondeurs, prix moyens et délais. Depuis la racine, Node 22.23.3 et dépendances installées :

```sh
set -e
pnpm --filter @dodash/models build
file=docs/analysis/evidence-paper-stop-market-2026-12-21.json
out=$(mktemp)
node apps/agent/scripts/paper-stop-market.mjs --replay "$file" > "$out"
cmp "$file" "$out"
```

[Protocole](../../models/paper-stop-market.md) · [Revue](../../models/paper-stop-market.review.md) · [Banc local](../../apps/agent/scripts/paper-stop-market.mjs). Le mode de collecte distinct n'a été lancé qu'une fois. Prochaine étape proposée : tester hors ligne un adaptateur de lecture d'une position paper publiée (identité, révision, échéance et arrêt à la fermeture). Aucune connexion permanente ou autorisation d'exécution n'en découle.
