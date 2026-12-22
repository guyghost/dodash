# P2.0v — Instantané C isolé et observation publique bornée

Statut : normatif (2026-12-21). Diagnostic technique ponctuel, non armé.

## Constat

Le [pilote ponctuel](../docs/operations/paper-abc-public-2026-12-20.md) repart à plat à chaque clôture. Une décision peut seulement réserver une entrée, son exécution exige un pas ultérieur. Le [pont](paper-stop-bridge.md) est réservé à la répétition de janvier. Ne déplacer ni bougies ni carnets. Le [holdout breakout](paper-breakout-holdout.md) reste aveugle : aucune lecture d’archive, comparaison, statistique de rendement, sélection de signal ou calibration. Le diagnostic utilise les mêmes dates publiques, pas un échantillon indépendant.

## Résolution pure et effets

- `paperStopShadowRequests(now)` et `decodePaperStopShadow(now,responses)` : dernier close UTC 5 min âgé d’au moins 60 s selon `publicPilotRequests`. Départ autorisé seulement entre +60 s et +180 s inclus après ce close, sinon `OUTSIDE_WINDOW` sans réseau. Quatre demandes `candleSnapshot` fixes, 212 bougies closes chacune, 200 d’échauffement et 12 décisions. Vérifier toutes les fenêtres de 201 via `decodePublicPilot` aux dates de chaque pas, séries et longueurs exactes. Aucune bougie future ou en cours. Codes fermés `INVALID_GRID`, `SOURCE_UNAVAILABLE`.
- `START` explicite → lecture publique unique bornée par `readCandleResponses` (30 s, 256 Kio par réponse, aucun réessai). En mémoire, 12 pas chronologiques de `stepPaperAbcBook` bras C uniquement, premier à plat puis livre précédent, `enduranceIndicators` avec son historique roulant de 200 bougies, une seule nouvelle bougie par pas après le premier. Contrôler révision, identité, clôture et les quatre décisions à chaque pas. `INVALID_STEP` si rupture ; aucun rapport économique. Ni persistance du livre ni publication antidatée.
- `resolvePaperStopShadow` : à `PUBLISH` enregistrer l’heure effective après calcul complet, monotone depuis la demande, délai total de préparation ≤ 45 s et ≥ 60 s restantes avant le close suivant, sinon `EXPIRED`. Extraire des quatre dernières décisions les positions signées effectivement ouvertes avec protection cohérente, quantité absolue, côté, entrée et stop. Refuser `INVALID_POSITION` si incohérence. Un ordre en attente n’est pas une position. À plat → `FLAT`, zéro L2 et fin. Sinon `OBSERVE` : acteurs [P2.0r](paper-stop-observer.md) distincts 5/15 s sur le stop figé, au plus 12 créneaux de 5 s par produit à partir du premier multiple de 5 s ≥ publication, strictement avant clôture. Une lecture partagée par créneau utile, seulement pour les cadences encore en veille ; pas de demande après leurs contacts. Réutiliser le lecteur [P2.0s](paper-stop-market.md) (limite de départ 500 ms, délai 2 s, profondeur validée) ; trame antérieure à publication, répétée, invalide ou absente → `MISS`, pas de rattrapage. HTTP 429 → arrêter après le lot courant. Régression d’horloge ou erreur d’acteur → refus. `HALT` final sans faux `CLOSE`, fin censurée, premier contact et profondeur indicative uniquement. Les états `failed` et `halted` restent stables jusqu’à `RESET`. Aucune nouvelle machine de trading : réutiliser les acteurs portefeuille et observateurs existants.
- Commande locale `--public-once` seulement, modes de test injectés hors ligne. Sortie JSON technique : horodatages, empreinte des entrées normalisées, compteurs, état final, protections observées et diagnostics par cadence, sans historique des décisions, solde, PnL ou comparaison financière. Pas de secret, compte, route d’ordre, mutation du pilote, collecte réservée, déploiement, service ou reprise automatique.

## Invariants

1. Un essai autorisé séparément, au plus 4 + 48 POST anonymes à `https://api.hyperliquid.xyz/info`. Aucun prix fabriqué en cas d’inactivité. Ne jamais chercher une autre heure pour obtenir une position.
2. Seule la dernière publication est observable. Les 12 pas sont reconstruits après coup, pas une heure d’observation en direct. Publier le retard et la censure. Aucun gain inféré.
3. Les campagnes existantes ne sont ni modifiées ni consultées. Un futur suivi continu et sa période indépendante exigent un autre protocole.

## Vérification requise

- V1 — fenêtre, timestamps, grille, identités, données manquantes, protection LONG/SHORT, réservation, expiration.
- V2 — transport simulé, vrai moteur C en mémoire, continuité des 12 pas, zéro L2 à plat, contacts et trous, arrêt 429 et bornes ; non-régression pilote et lecteur L2.
- V3 — si autorisé, un seul essai public ; vérifier hors réseau l’empreinte et les diagnostics ou le refus. Rapport daté, limites et régression globale.
