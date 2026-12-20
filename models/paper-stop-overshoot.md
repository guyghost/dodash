# P2.0q — Franchissement du stop déjà publié

Statut : normatif (2026-12-20). Sensibilité historique locale à transactions constantes, aucun ordre réel.

## Constat

C [détecte déjà les mèches](paper-signal-policy.ts), mais le MARKET du rejeu utilise la clôture à +1 ms. Sur 35 `PAPER_STOP_LOSS`, le stop porté avant la bougie a été touché 33 fois. Deux sorties BTC ne peuvent pas être anticipées avec ce seuil. L'OHLC ne donne ni chronologie fine, ni liquidité disponible.

## Résolution pure

`resolvePaperStopOvershoot(input)` reçoit `side` LONG/SHORT, `entryAt`, `stop` porté avant la bougie et `bar` (start, open, high, low, close). Sur `BAR_OBSERVED`, refuser (`INVALID`, code fermé) les entrées non finies, prix non positifs, horodatages non entiers sûrs ou négatifs, côté inconnu, OHLC incohérent ou entrée après start. Sans contact (low > stop en LONG, high < stop en SHORT) : `UNCHANGED`, référence close dans tous les scénarios. Sinon `TOUCHED` : référence conditionnelle min(open,stop) en LONG, max en SHORT, jamais le stop si ouverture au-delà. Égalité incluse. Référence de stress extrême low en LONG, high en SHORT. Rendre les prix simulés des quatre modes : `C` close, `TRIGGER` conditionnel, `STRESS` conditionnel avec 4 pb de glissement additionnel, `EXTREME` extrême défavorable de la bougie comme sensibilité rétrospective uniquement. Tous appliquent 2 pb défavorables (6 au total pour STRESS si touché), rejeter les résultats non finis ou non positifs. Aucun effet, aucune machine ou transition opérationnelle nouvelle.

## Invariants

1. Les 35 sorties et 78 autres transactions de C sont figées. Ne pas réécrire l'heure, utiliser un stop resserré en fin de bougie, filtrer les seuls dépassements défavorables, ni appliquer le scénario aux `PRIOR_STOP` ou stops suiveurs. Aucun nouveau paramètre actif, accès prospectif, déploiement ou collecte.
2. Le banc local recalcule à chaque prix les 6 pb de commission de sortie ; quantité, prix et commission d'entrée réels conservés. Ne pas affirmer qu'un seuil est garanti ni que l'extrême est une exécution observable. Aucun résultat de surveillance à la seconde ou à la minute déductible de ces bougies.
3. `AUDIT_COMPLETED` : si empreintes, montants ou entrées divergent, abandon sans rapport ; sinon publication locale explicite. Le cycle existant et ses états failed/halted soumis à RESET restent intacts.

## Vérification requise

- V1 : côtés, contact exact, rebond, gap, absence de contact, entrée tardive, OHLC, horloges, prix invalides, calculs extrêmes et immutabilité.
- V2 : reproduire deux fois la trace C de 19 196 lignes, joindre les 35 sorties, réconcilier leurs prix, coûts et montant net. Vérifier la causalité des stops et l'identité des deux cas sans contact.
- V3 : recalcul indépendant, net du portefeuille, pires pertes, budgets dépassés, trois épisodes simultanés, ventilation actif et retraits de journées. Ne pas conclure à une amélioration dynamique.
