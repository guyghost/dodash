# P2.0r — Observation passive des stops, une fenêtre de cinq minutes

Statut : normatif (2026-12-21). Première étape locale hors ligne.

## Constat

[P2.0q](../docs/analysis/paper-stop-overshoot-2026-12-20.md) ne permet pas d'inférer la liquidité à l'instant du contact. Un carnet est une offre affichée et non une exécution. Le lecteur d'exécution existant ne conserve pas la profondeur. Ne pas l'appeler. Réutiliser `isP7DepthBook` et `consumeP7Depth` sans modifier P7 ni utiliser ses archives.

## Résolution pure et machine XState v5

Un acteur par position paper et par fenêtre. `resolvePaperStopObserver(state,event)` calcule seul le nouvel état et le diagnostic à codes fermés ; `paperStopObserverMachine` orchestre les événements sans horloge, réseau ou ordre. Contexte immutable borné à un premier contact et des compteurs. Aucun changement dans le pilote.

- `idle + START` : à plat (`position:null`) → `ended/FLAT`, zéro lecture. Sinon identifiant BTC/ETH/SOL/XRP-USD, side LONG/SHORT, quantité positive, stop positif porté avant observation, enteredAt ≤ publishedAt, fenêtre [start, start+300000) alignée UTC, start ≤ publishedAt < fin, cadence 5000 ou 15000 ms. `watching` à partir du premier créneau start+k×cadence ≥ publishedAt. Les données de la position sont copiées et gelées pour cette fenêtre ; nouvelle révision ou fermeture anticipée → `HALT`, jamais recoller deux positions.
- `watching + SAMPLE` : un seul créneau par événement, requestAt exactement sur la grille choisie ; en avance, doublon, hors fenêtre, mauvaise identité ou régression → `failed`. Un saut compte tous les créneaux manquants depuis le prochain attendu. `MISS` daté sur la grille (absence ou expiration) compte aussi son propre créneau. Horodatages UTC ms entiers sûrs non négatifs, sommes sûres. Exiger publishedAt ≤ bookAt ≤ receivedAt, requestAt ≤ receivedAt < fin, âge receivedAt−bookAt et aller-retour receivedAt−requestAt ≤ 2000 ms, bookAt strictement croissant entre carnets valides. Refuser carnet structurellement invalide, verrouillé ou croisé. Un échantillon périmé ou trop lent compte comme manqué, jamais comme non-franchissement. Les incohérences d'horloge, prix ou structure vont en `failed`.
- Premier meilleur bid ≤ stop en LONG ou meilleur ask ≥ stop en SHORT : `contact`. Conserver créneau, bookAt, receivedAt, âge, aller-retour, bid, ask, quantité et nombre de trous avant contact. Estimer la vente LONG sur bids ou l'achat SHORT sur asks pour la quantité complète, VWAP et glissement adverse signé en pb par rapport au stop. Si profondeur insuffisante : `INSUFFICIENT_DEPTH`, pas de prix ni d'écart, ne jamais remplacer ce contact par un meilleur carnet. Autre erreur numérique → `failed`. `contact` ne sollicite plus de carnet ; les événements SAMPLE/MISS suivants sont ignorés.
- `watching | contact + CLOSE` : même produit, fin exacte et close positif. Compter les derniers créneaux manquants seulement si encore en veille. `ended` : `NO_CONTACT` si série complète sans contact, `INCOMPLETE` si trous sans contact, sinon `INSUFFICIENT_DEPTH` ou `OBSERVED` avec indicateur de couverture. Le premier contact observé après des trous ne prouve pas le premier contact réel. Comparer le VWAP disponible au témoin C (close ajusté de 2 pb défavorables), 6 pb de commission sur chaque sortie, même taille, écart net positif si observation meilleure. Ni double glissement ni projection d'un gain si le témoin n'a pas de sortie confirmée : `CLOSE` inclut `baselineStop:boolean`, écart nul au sens `null` si faux. Une fin sans créneau éligible donne `INCOMPLETE`.
- `HALT` depuis un état actif → `halted`. `failed`, `halted` et `ended` stables jusqu'à `RESET` explicite vers `idle`. Événement hors séquence actif → `failed` sauf exceptions ci-dessus. Aucun redémarrage implicite.

## Invariants

1. Aucun ordre, secret, réseau, processus permanent, écriture métier, branchement au pilote ou lecture prospective. Banc local explicite sur carnets synthétiques uniquement, résultats sur stdout. Pas de modification des campagnes, de l'agent ni des règles de protection.
2. Même séquence synthétique de base à 5 s ; à 15 s, sous-échantillon strict de la grille, aucun comblement ni recherche rétrospective. Une cadence ne voit pas les événements de l'autre. Comparer aussi les contacts sans sortie de C et les sorties sans contact observé.
3. La référence stop est publiée avant toute observation, jamais reconstruite depuis la clôture future. Aucun point du carnet n'est un fill garanti. La latence mesurée est celle des requêtes simulées, pas celle d'un ordre.

## Vérification requise

- V1 : LONG/SHORT, égalité, plusieurs niveaux, profondeur insuffisante, carnets invalides, valeurs non finies, copie des entrées, référence et frais.
- V2 : parité cœur/acteur à chaque événement, grille, publication tardive, temps limites, trous, doublons, premier contact irréversible, absence de position, fin, arrêt, échec, RESET.
- V3 : banc reproductible 5/15 s, rebond entre lectures, contact durable, absence de contact, trou et insuffisance ; contrôle des lectures et écarts, aucune activité externe. Rapport distinct des études historiques.
