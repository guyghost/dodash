# P1.7g — Surveillance indépendante du pilote paper A/B/C

Statut : normatif (2026-12-20). Proposition à valider, sans armement.

## Constat

Le [pilote](paper-abc-continuous.md) ne peut pas signaler seul la disparition de son déclencheur. Les [alertes de démonstration](paper-abc-monitor.md) sont locales et synthétiques. Surveiller les transactions validées, pas la disponibilité de Cloudflare. Aucun événement de surveillance ne pilote une décision financière.

## Résolution pure et machine XState v5

`resolvePaperAbcWatch({expectedRun, previous, evidence, now}) → {state, code, incident, effect}`. Horloge UTC entière fournie par le surveillant, identité et calendrier issus du manifeste approuvé, jamais du dernier ping. `evidence` : lecture atomique du contrôle, version, curseur, trois révisions et dernière clôture durable, ou `UNAVAILABLE`. Aucun accès aux soldes ni aux commandes.

- `idle + ENABLE → waiting` seulement pour un manifeste privé approuvé en mode `PAPER_ONLY` ; sinon `INVALID_CONFIG → failed`. Non configuré : `DISABLED`, zéro lecture. Un déclencheur indépendant par minute, `TICK → reading`, lecture seule bornée à 10 s ; deuxième tick simultané `BUSY` sans effet.
- `READ_OK → checking` : identité, clôture ou curseur invalide, régression ou horloge décroissante → `INVALID_EVIDENCE → failed`. Arrêt durable → `STOPPED → halted`, panne durable → `ENGINE_FAILED → failed`. Révisions différentes → `UNSYNCHRONIZED → critical`. Fin cohérente à 8 064 → `COMPLETE → ended`. Sinon prochaine clôture = première clôture + curseur × 5 minutes. Avant première échéance → `WAITING`, sans alerte. Absence de premier lot traité comme curseur zéro si le contrôle est valide.
- `CHECKED` : dès +15 minutes sur la clôture attendue, `LAG_LIMIT → critical` selon `resolveContinuousFreshness` ; dès +5 minutes `LATE → warning`, sinon `ON_TIME → healthy` après première publication. `READ_TIMEOUT | READ_FAILED → critical` avec `UNAVAILABLE`, jamais de vert par défaut. Un refus de risque valide ne crée pas d’incident.
- `INCIDENT_OPENED | ESCALATED | REPLACED | RESOLVED` : inscrire état et notification locale dans une transaction distincte du journal économique. Une occurrence active par run, identifiant stable par famille et numéro d’ouverture ; +5 et +15 même occurrence. Répétition identique sans effet. Changement de cause sans annoncer de guérison. Résolution seulement sur preuve cohérente, fraîche et plus avancée que la dernière preuve saine ou le curseur de retard, y compris fin valide. Un ping ne clôt rien.
- `WRITE_FAILED → failed` signalé au superviseur appelant, aucune fausse livraison. `failed` et `halted` stables jusqu’à `RESET` humain après diagnostic : retour `idle`, conserver les preuves, jamais de réarmement du pilote. `ended` terminal. Aucun `STOP` émis.

## Invariants

1. Première intégration locale sur contrôles paper de test, journal d’alertes privé borné à 100 événements par run, déduplication durable après redémarrage. Aucun webhook, courriel, secret ni publication ; un canal externe demande un accord distinct.
2. Aucun changement des agents actifs, collectes de janvier, manifeste de février, démo, protections, ordres et paramètres A/B/C. Aucun accès marché, aucune transition confiée à un LLM.
3. La panne du surveillant lui-même ne peut pas être détectée par ce seul surveillant. Distinguer absence de preuve et preuve de retard. Pas d’activation implicite de C3.

## Vérification requise

- V1 : désactivé, mauvais manifeste, attente initiale, aucun lot, +4:59/+5:00/+14:59/+15:00, dernier lot et fin.
- V2 : lecture indisponible, déclencheur manquant, régression, désynchronisation, retour sans progrès puis reprise, escalade et remplacement.
- V3 : concurrence, restauration après écriture, panne de journal, déduplication et borne 100, états terminaux, RESET sans effet économique. Vérifier zéro appel d’ordre, de réseau externe ou de mutation du pilote.
