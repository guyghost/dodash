# P2.0w/x — Relais du stop publié et durée du pas C

Statut : normatif (2026-12-22). Banc local hors ligne, sans armement.

## Constat

L’[instantané C](../docs/analysis/paper-stop-shadow-2026-12-22.md) a publié à +89,985 s, à plat. Son moteur emploie déjà un pas initial puis onze pas incrémentaux. L’[observateur](paper-stop-observer.md) ne couvre qu’une fenêtre UTC. Une frontière de bougie ne constitue ni une publication ni une révocation. Le [pont de répétition](paper-stop-bridge.md) ne doit pas changer de sens a posteriori.

## Résolution pure et machine XState v5

`resolvePaperStopContinuity(state,event)` et `paperStopContinuityMachine` par produit. Le banc reçoit des publications C validées, horloge et carnets injectés. Aucun effet dans la machine. Un relais par instance (deux fenêtres consécutives au plus), deux cadences, une trame par créneau utile.

- `idle + PUBLISH` : révision positive, close UTC 5 min, publication dans [close, close+300000[, position protégée (produit, côté, quantité absolue, enteredAt ≤ close+1 et ≤ publication, stop) ou `null` → `watching` ou `flat`. Horloges entières sûres. Le premier créneau par cadence est le premier multiple UTC ≥ publication. Date limite exclusive = premier close + 600000 ms.
- `watching + BOOK | MISS` : créneau suivant exact, identifié par produit et révision. Réutiliser P2.0s pour le carnet brut et P2.0r pour bid/ask, profondeur et premier contact. Les deux cadences partagent les multiples communs. À la frontière, poursuivre avec le stop en vigueur sans exiger la publication suivante. L’âge du carnet, pas sa seule réception, doit respecter la publication ; `MISS` pour indisponibilité, ancien carnet, profondeur invalide ou délai excessif. Régression d’horloge ou identité incohérente → `failed`. Aucune lecture depuis `flat`, après contact des deux cadences ou à l’échéance. Conserver premier contact (même sans profondeur), révision, stop, compteurs et trous par cadence, y compris à travers la frontière.
- `PUBLISH` suivant : révision +1 et close +300000 stricts. Doublon identique sans effet. Publication monotone : compter comme manqués les créneaux non servis strictement antérieurs, sans relire le passé. Même position (produit, sens, heure, quantité) : remplacer atomiquement le stop à publication, jamais le desserrer. À égalité de créneau encore libre, publication d’abord ; aucun créneau consommé deux fois. `null` révoque immédiatement la veille → `flat`, conserve le diagnostic, sans conclure à une exécution. À plat une nouvelle position démarre seulement à sa publication. Ne pas rattacher un ancien contact à une autre position. Publication manquante à l’échéance : signaler l’absence, aucun prolongement automatique.
- `HALT` → `halted` ; `failed` et `halted` stables jusqu’à `RESET` explicite. Codes fermés. Coquille : une seule lecture injectée en vol, annuler à nouvelle publication ou arrêt ; réponse tardive écartée même si le lecteur ignore l’annulation. Pas de rattrapage réseau. Le stop observé est celui connu, pas nécessairement celui du moteur en cours de calcul. Aucun ordre, calcul de gain ou modification des protections.

## Mesure P2.0x

Instrumenter en option le parcours existant `runShadowBook` sans changer sa sortie ni le chemin de la commande publique. Horloge monotone locale. Même fixture synthétique 12 pas que P2.0v. Isoler validation et chargement, premier pas (deux calculs par actif) puis 11 incréments (un par actif) ; ventiler indicateurs et portefeuille, médiane et maximum des incréments. Vérifier l’identité exacte des quatre décisions finales avec le parcours non chronométré. Le banc local combine une position issue du moteur et un relais simulé ; publication suivante, délai et carnets explicitement synthétiques. Ni promesse de délai de production ni preuve de disponibilité concurrente sous charge.

## Invariants

1. Aucun trou silencieux entre deux publications ; aucun stop antidaté. Une publication après clôture ne prouve pas que la position était encore détenue durant ce délai.
2. Maximum 120 créneaux de 5 s et 40 de 15 s ; pas de lecture hors plage. Observation censurée, sans fausse clôture. Ne pas modifier les protocoles historiques ou la commande publique ponctuelle.
3. Zéro réseau, collecte prospective, ordre, compte, déploiement ou activation. Les mesures chronométrées varient ; les événements simulés et décisions doivent être reproductibles.

## Vérification requise

- V1 — LONG/SHORT, relais à la frontière et à égalité, publication tardive ou manquante, trous, contacts, profondeur, révocation, doublons et erreurs d’identité, de temps ou de stop.
- V2 — parité cœur/acteur, HALT/RESET, course lecture/publication, arrêt d’un lecteur bloqué, borne et partage des lectures ; scénario de +90 s sur le stop précédent puis remplacement.
- V3 — douze pas du vrai moteur local sur fixture, parité avec/sans chronométrage, recalcul des durées, rapport daté et régression P2.0v et globale.
