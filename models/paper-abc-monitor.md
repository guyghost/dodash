# P1.7e — Alertes interactives du comparateur synthétique

Statut : normatif (2026-12-19). Modèle soumis à validation humaine avant implémentation.

## Constat

Le [pilote P1.7c](paper-abc-continuous.md) distingue une clôture attendue d’un arrêt durable. Sa [sonde de fraîcheur](paper-abc-continuous.ts) détecte un retard de quinze minutes, mais ne prévient personne si le déclencheur disparaît. La démo choisie teste les réactions de l’interface, pas un service d’astreinte. Elle ne surveille pas les collectes de janvier.

## Résolution pure et machine XState v5

`resolvePaperAbcMonitor({evidence, now, previous}) → {status, code, severity, comparable, incident, history}`. Uniquement faits synthétiques du [comparateur](paper-abc-dashboard.md) et horloge UTC simulée. `now` est fourni par le scénario et non par le navigateur. Évaluer le dernier lot durable de la simulation, indépendamment du point inspecté sur la courbe. Temps et identifiants invalides → `INVALID_EVIDENCE` ; absence de lot attendu non échu → `WAITING`, jamais vert par défaut.

- `LOAD_DEMO` : `idle → checking → healthy | waiting | warning | critical | halted | failed | ended`. Machine en mémoire par page. Effets : rendu et annonce accessible d’un changement d’incident, aucun écrit distant. Afficher « Alertes simulées · aucun envoi » et l’heure simulée.
- `SIMULATE_DELAY` avance la seule horloge à cinq minutes après la prochaine clôture attendue, sans changer les comptes : `LATE` (avertissement). `SIMULATE_MISSED_WAKE` l’avance à quinze minutes révolues : `LAG_LIMIT` (critique), via `resolveContinuousFreshness` ; la démo ne prétend pas qu’un STOP a été exécuté. Avant +5 min, pas d’avertissement de retard. Le délai part de la clôture attendue, pas du dernier chargement de page.
- `SIMULATE_DESYNC` fournit une révision antérieure d’un seul bras → `UNSYNCHRONIZED` critique ; masquer comparaisons, courbes et écarts. `SIMULATE_STOP` fournit un état arrêté → `halted`, avec dernier historique cohérent explicitement en lecture seule. Aucun événement ne commande le moteur. Un refus de risque normal n’est pas une panne.
- `RESTORE_SYNC` rétablit une observation cohérente à heure non décroissante, avec les lots synthétiques manquants, et clôt l’incident réversible. Prévoir une réserve de lots pour cette progression ; ne pas inventer de transactions. Si le scénario est épuisé, proposer `RESTART_DEMO`. Une preuve de reprise exige une nouvelle révision au-delà du retard, pas un simple ping. `failed` et `halted` restent stables jusqu’à `RESET_DEMO` explicite ; `ended` n’attend plus de clôture. `RESET_DEMO` ou `RESTART_DEMO` ouvre une nouvelle simulation identifiée et remet l’horloge initiale, jamais un RESET de campagne.

## Invariants

1. Priorité : preuve invalide ou état incohérent → `failed` ; arrêt durable → `halted` ; désynchronisation → `critical` ; fin complète → `ended` ; sinon retard critique, avertissement ou attente/état nominal. Une incohérence des livres interdit la comparaison même en cas d’arrêt. En retard, seul le dernier lot commun est affiché avec sa date et la mention de retard.
2. Un incident actif par simulation, clé stable par famille et échéance. Répéter un contrôle sans changement n’ajoute aucune entrée. L’escalade `LATE → LAG_LIMIT` actualise la même occurrence. Changer de famille consigne le remplacement, sans annoncer une guérison. Résolution horodatée uniquement sur preuve ; distinguer réinitialisation de démonstration et résolution. Conserver au plus 20 événements récents, en mémoire jusqu’au rechargement. Pas de stockage, de webhook, de SMS, d’e-mail, de permission navigateur ni de processus autonome.
3. Texte, icône et heure complètent la couleur. Rendre visibles la cause, la dernière clôture commune, le retard et l’action de démonstration possible. Aucun bouton ambigu « Arrêter » ou « Relancer » qui laisserait entendre un contrôle réel. Aucun secret ou message brut d’exception à l’écran.

## Vérification requise

- V1 : +4:59, +5:00, +14:59, +15:00, délai calculé sur la bonne clôture, date invalide, absence de lot et fin sans fausse alerte. Inspecter le passé ne modifie pas la santé.
- V2 : incident dédupliqué, escalade, famille remplacée, récupération avec et sans progrès, désynchronisation puis resynchronisation, arrêt stable, réinitialisation explicite, historique borné et isolation entre pages.
- V3 : sur la démo Cloudflare, parcourir chaque scénario sans réseau additionnel ; vérifier masquage des écarts, annonces clavier et absence de canal externe. La surveillance indépendante et le canal STOP privé restent bloquants pour C3.
