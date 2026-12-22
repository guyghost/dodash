# P2.1h — Publication après réception des bougies et calcul effectif de C

Statut : normatif (2026-12-22). Rejeu causal local, sans armement.

## Constat

[Le plan P2.1g](paper-stop-autonomy.md) hérite des publications à +60 001 ms de [P2.1f](paper-stop-handoff.md). Sur 1 448 départs L2, 34 précèdent la première réponse de bougies de leur révision. Ces créneaux touchent 17 renouvellements ETH/XRP ; deux changements de prix de stop. Les deux annulations à la clôture méritent également un contrôle. Les temps de réponse seuls ne mesurent pas la durée de C.

## Résolution pure

`resolvePaperStopPublication(input)` → calendrier vérifié ou refus fermé. `resolvePublishedStopAt(input)` → `ACTIVE | FLAT | DISCARD | CLOSED | INVALID_TIME | INVALID_SEQUENCE`. Projections de preuves terminales, pas de nouveau pilote : les acteurs journée et transport restent en lecture seule. Pas de transition d’armement, ni de remplacement des contrats historiques.

- Vérifier les 288 lots C et le témoin P2.1f, reproduire le plan P2.1g et le journal nominal complet (identités, ordre, horaires, résultats et tête). Aucun journal incomplet, en échec, arrêté ou altéré. Vérifier les quatre `RESULT` bougies OK de chaque révision, le produit et les délais. `READY` au maximum des quatre réceptions, jamais au premier retour. `COMPUTED` après exécution effective sur Node 22 des indicateurs Tau puis du pas C. `PUBLISHED` seulement après parité exacte du livre, des décisions, opérations et omissions avec la révision confirmée. Temps virtuel de publication = `READY` + durée monotone locale arrondie au ms supérieur, incluant la comparaison. Mesure hors chargement du moteur, sans préchargement d’indicateurs futurs, sans extrapolation de délai distant. Refuser les régressions, doublons, erreurs, délais non positifs, échéance suivante atteinte ou dépassée ; aucun résultat partiel présenté comme valide.
- Périmètre mesuré prédéfini : toutes les révisions pour lesquelles au moins une poche est protégée avant ou après le pas, y compris les révocations. Pour chaque séquence contiguë repartir du livre antérieur relu et vérifié puis propager les livres recalculés. Aucun coût fictif pour les cycles plat → plat : contrôler les quatre réponses, mais ne pas annoncer d’heure de publication mesurée. La sélection hors ligne définit seulement le périmètre du diagnostic, jamais la valeur du stop. Aucun réglage après observation.
- `DISPATCH` sur trace L2 déjà facturée : utiliser le dernier état publié à l’heure d’envoi, nouvelle publication prioritaire à égalité. Jamais de protection future, ni d’héritage d’une position révoquée. `FLAT` avant première publication ou après révocation ; `ACTIVE` avec produit, révision, sens, entrée, quantité et stop publiés. `RECEIVE` à la publication suivante ou après, ou réponse manquante → `DISCARD` sans réattribution ni nouvel envoi. `CLOSED` à minuit exclusif. Les simples dates de règlement C ne sont pas des dates de publication. Les réponses simulées de transport ne sont pas des carnets de marché.
- Distinguer les départs inchangés, sur ancienne révision, avant ouverture et les réponses écartées. Réexaminer séparément les deux départs annulés de P2.1f avec la même fonction de délai que le plan, sans générer de requête ni les ajouter aux tentatives. Décrire la protection encore connue sans en déduire une position réellement détenue. Produire un relevé de durées réutilisable en mode vérification hors ligne ; une nouvelle mesure peut naturellement différer.

## Invariants

1. Témoins, livres, paramètres, seuils et journaux intacts. Lecture seule et aucune modification de l’exécution active, des archives réservées ou des périodes futures. Aucun réseau, collecte, secret, ordre, déploiement, service ou programmation.
2. À aucun instant un calcul en cours ne remplace la protection publiée. Sans preuve valide, refus fermé. Aucun faux prix, contact, gain, nouveau PnL ou conclusion de rentabilité. L’expérience mesure la causalité du plan figé, pas une nouvelle collecte adaptative.
3. L’horloge combine délais de transport simulés et calcul local réel. Les coûts de persistance et de propagation sur cible restent à mesurer avant tout lancement.

## Vérification requise

- V1 — quatre réponses distinctes, dernière réception, calcul, parité, séquences, horloge, bornes, égalité, renouvellement LONG/SHORT, révocation, en vol, trou et minuit.
- V2 — rejeu incrémental sans anticipation des cycles exposés, témoins non modifiés, refus d’altération et de commande ambiguë, reproduction du diagnostic avec durées enregistrées.
- V3 — contrôle indépendant des 288 lots, des 1 448 départs, des 34 cas précoces et des deux annulations, détail des stops différents, rapport français, limites et régressions.
