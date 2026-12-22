# P2.1a — Relais persistant des protections C dans le runtime Cloudflare

Statut : normatif (2026-12-22). Intégration isolée sans activation.

## Constat

Le [moteur C](paper-stop-shadow.md) sous Node 22 sait produire une position protégée. L’[écart numérique workerd](../docs/operations/paper-abc-endurance-2026-12-20.md) interdit de substituer le moteur embarqué à la référence. Le [relais](paper-stop-continuity.md) est borné à deux clôtures, le [journal de capacité](paper-stop-campaign.md) ne réserve pas les lectures individuelles. Les portefeuilles actifs ne sont pas la stratégie C.

## Résolution pure

`resolvePaperStopCloud(state,event) → state` et `paperStopCloudMachine` XState v5. Une session technique isolée par produit BTC/ETH/SOL/XRP-USD, identité de répétition distincte, quatre clôtures successives de cinq minutes, horloge injectée. Aucune entrée fournie par le portefeuille actif. La coquille Node 22 calcule C sur les douze pas synthétiques existants, conserve la décision finale validée et transmet sa projection protégée ou à plat. Les trois actualisations suivantes et les carnets sont explicitement synthétiques. Le Worker ne calcule aucun indicateur et ne prend aucune décision économique.

- `idle + PUBLISH` → `flat` ou `watching`. Même grille, identité de position, stop monotone, ancien stop jusqu’à publication, premier contact et doublon identique que P2.0w. Réutiliser le cœur de continuité avec une borne explicite interne ; conserver strictement la limite de deux clôtures de son API historique. Fin exclusive fixe à première clôture + 1 200 000 ms. Aucune prolongation par un événement. Pas de cinquième publication. Une publication absente n’autorise pas à franchir deux frontières sans mise à jour : arrêt et lacune explicites.
- `watching + RESERVE` → `pending` uniquement pour le prochain créneau UTC utile exact, produit et révision courants, clé unique session/produit/créneau. Enregistrer durablement la tentative avant d’autoriser le lecteur injecté. Les deux cadences consomment une seule tentative commune. `MISS` sans réservation pour un créneau sauté, sans dépense. `pending + BOOK | UNAVAILABLE` du même créneau → observation ou manque ; profondeur et âge selon P2.0s. Pas d’autre réservation en vol. Après deux premiers contacts, aucune nouvelle lecture pour cette position.
- `PUBLISH` valide pendant une lecture : invalider la tentative, compter le manque une seule fois même à égalité, puis appliquer le remplacement ou la clôture. Un résultat déjà invalidé ne change jamais la position ni les compteurs. Une clôture conserve son bilan séparé avant toute nouvelle position. `END` à échéance → `ended` après décompte des trous restants, sans liquidation. `STOP`, `RATE_LIMIT` ou `RECOVER` avec tentative incertaine → `halted`, sans remboursement ni relance. Reprise sans tentative en vol depuis le dernier préfixe validé. Identité, séquence, horloge, budget ou contenu invalides → `failed`. `failed` et `halted` stables jusqu’à `RESET` explicite hors journal, jamais de recyclage d’une identité ; `ended` terminal. Codes fermés.

## Effets et invariants

1. Durable Object SQLite dédié, transaction synchrone avec vérification de séquence, événement et état persistés ensemble. Aucune I/O dans le modèle. Vérifier la concordance du préfixe à la réouverture ; refus d’un journal incohérent. Une réservation incertaine reste consommée même après redémarrage. Maximum 240 lectures par produit, dont 80 créneaux partagés, zéro à plat. Ne pas inventer de lecture passée.
2. Aucune liaison aux Workers existants, aucun secret de trading, ordre, prix réel, alarme ou cron. Pas de route de commande publique. Worker privé, sans workers.dev ni URL de prévisualisation ; tests par injection locale sous Miniflare sur le bundle exact. Une éventuelle publication séparément approuvée ne crée qu’une version dormante isolée, sans appel distant ni changement des portefeuilles.
3. Aucun changement de stratégie, d’oracle, de protocole historique ni des six preuves d’activation. Ne pas confondre ce raccordement avec la persistance du livre économique complet, la parité du moteur cible ou une campagne de marché.

## Vérification requise

- V1 — parité acteur/cœur, au moins trois relais sans perte de premier contact, limites, STOP, clôture, anti-doublon, publication manquante, données tardives, erreurs et non-régression P2.0w.
- V2 — vérifier sous workerd le journal, la réservation avant lecture, la reprise entre clôtures, la panne en vol, les compteurs partagés, les refus et la fin. Comparer les résultats au cœur Node 22 sur la projection du véritable calcul C synthétique et sur un témoin à plat.
- V3 — vérifier le manifeste Cloudflare isolé, le périmètre et les régressions globales ; consigner le résultat, les limites et l’empreinte du bundle. Pas de mesure de rentabilité.
