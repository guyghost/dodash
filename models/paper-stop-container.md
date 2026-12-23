# P2.1j — Parité du moteur C dans Cloudflare Containers

Statut : normatif (2026-12-23), validation humaine avant implémentation. Qualification isolée, pas de campagne.

## Constat

[Le collecteur](paper-stop-collector.md) utilise Node 22.23.3 et un worker thread. [L’écart workerd](../docs/operations/paper-abc-endurance-2026-12-20.md) exclut le transfert des calculs à un Worker classique. Le disque du conteneur ne doit jamais être la seule trace d’une tentative. Premier jalon : exécuter le vrai moteur C sans ordinateur personnel une fois lancé, sur la trajectoire synthétique connue. Ne pas réutiliser le pilote public.

## Résolution pure et effets

`resolvePaperStopContainer(proof)` → `MATCH | INVALID_PROOF | DIVERGENT`. Vérifier Node 22.23.3, Linux x64 sur cible, identité du scénario, révisions et empreintes exactes des deux livres du test `paper-stop-collector-engine.test.mjs`, unique protection SOL LONG à 12 puis quatre poches à plat à 13, durées finies positives. Aucun ajustement de seuil. La comparaison porte sur ces deux livres, pas sur tous les calculs possibles.

- Image Docker Linux amd64, utilisateur non privilégié, contexte minimal explicite sans secret ni historique Git. Même calcul Tau/C, mêmes 212 puis 2 bougies synthétiques par produit, départ virtuel 2026-12-23 12:01 UTC. Interdire toute entrée marché et tout paramétrage du calcul par requête. Vérifier la référence native puis l’image locale avant publication ; arrêt sur écart, cible inconnue ou construction impossible.
- Worker privé `dodash-paper-stop-container` et Durable Object SQLite dédiés. `idle + PROBE → running` : réserver durablement une seule tentative avant démarrage. `RESULT → ended` uniquement avec MATCH ; divergence, erreur ou expiration → `failed` ; reprise incertaine ou STOP → `halted`, jamais de deuxième émission. Veto stables, RESET hors session seulement. Machine XState v5 pour l’admission et la fin. Un seul conteneur, Internet désactivé à l’exécution, arrêt explicite après le résultat, délai d’inactivité et borne interne de cinq minutes maximum. Stocker le verdict et la preuve hors du disque éphémère. Aucun ordre ni accès au portefeuille.
- Si autorisé et prérequis satisfaits : publier séparément sur le compte Cloudflare existant, sans workers.dev, URL de prévisualisation ou domaine. Déclenchement privé ponctuel uniquement, par événement interne ou Cron temporaire limité par une fenêtre UTC et la réservation unique. Vérifier la preuve technique par le plan de contrôle ou les journaux, sans secret. Désactiver tout déclencheur temporaire même sur échec et vérifier l’absence d’instance active. Si contrôle privé indisponible, rester dormant et déclarer la parité distante non vérifiée. Aucune exposition publique de secours.

## Invariants

1. Aucun changement de forfait, achat, accès aux archives réservées, ordre, nouvelle collecte Hyperliquid, modification d’une application existante ou activation continue. Une image et un service de test distincts, pas de push Git. Aucun secret d’exécution.
2. Repli : désactiver le déclencheur du banc, arrêter son instance, laisser la version privée dormante. Ne pas supprimer de données existantes. Une preuve absente ou incomplète ne vaut jamais MATCH.
3. L’étape suivante exigera un modèle distinct pour la persistance du livre complet et des réservations, la reprise, la supervision et la collecte continue. Ne pas confondre qualification synthétique et parité financière générale.

## Vérification requise

- V1 — intégrité, runtime, divergence, admission unique, délais et veto persistants.
- V2 — témoin Node, image amd64 sans réseau, Worker privé en simulation, refus HTTP, doublon, perte, fermeture et régressions.
- V3 — si autorisé, publication privée, un essai synthétique borné, comparaison des empreintes, vérification de fermeture, inventaire et rapport des limites ou du blocage.

## Amendement 2026-12-23 — P2.1j2, réception du Cron et preuve distinctes

Statut : normatif (2026-12-23), sous réserve de validation humaine. [Premier créneau](../docs/operations/paper-stop-container-2026-12-23.md) : aucune trace après quatre minutes de propagation. Un rejet silencieux était également possible ; aucune cause établie.

`resolveContainerTick(configured: unknown, scheduledTime: number, now: number)` → `DISARMED | INVALID_CONFIG | WRONG_TICK | OUTSIDE_WINDOW | ADMIT`. Absence de configuration → DISARMED. Sinon exiger une chaîne décimale canonique de 13 chiffres désignant un début de minute T du 23 décembre 2026 UTC. Exiger T ≤ scheduledTime ≤ now < T + 60 000, en millisecondes entières sûres ; tick invalide ou hors minute → WRONG_TICK, horloge invalide ou incohérente → OUTSIDE_WINDOW. Aucun arrondi de la fenêtre réelle.

1. `TICK` : désactiver les répétitions, tracer réception (temps numériques valides ou null) et code avant RPC. Refus → aucun effet métier. ADMIT → revérifier dans le Durable Object et après synchronisation, juste avant démarrage. Conserver la machine PROBE, le singleton `P2.1j-v1` et toute réservation antérieure, sans RESET. Tracer séparément demande de démarrage, disponibilité HTTP et verdict normalisé ou erreur fermée ; jamais de texte d’exception.
2. Après accord, une seule nouvelle minute, au moins 20 minutes après la fin du déploiement temporaire, sinon désarmer. Même service privé, même image par empreinte, scénario P2.1j inchangé. Une instance, cinq minutes maximum, aucun marché, aucune autre application modifiée.
3. Toujours retirer le Cron et la variable, vérifier la fermeture. Sans preuve complète : UNVERIFIED, aucune relance. La réception ou la disponibilité seule ne prouve pas la parité.

V4 — tester les bornes, fractions, ticks décalés, horloge future et absence de configuration. V5 — tester les traces ordonnées, le refus sans RPC, la perte RPC et le veto après réservation. V6 — rapprocher marge, événements, empreintes et inventaire après fermeture, même en cas d’échec.
