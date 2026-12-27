# Retrait des anciennes instances paper — inventaire préalable

27 décembre 2026 UTC · [Remplaçant en veille](paper-stop-autonomous-publish-2026-12-27.md) · **Retrait demandé en fin de transition, non exécuté.**

L’inventaire en lecture seule du compte Cloudflare a retrouvé douze Workers `dodash-paper-*`. Les instances de calcul, les objets SQLite, les services et les sessions de stratégie sont des choses différentes. `inactive` décrit le conteneur, pas les données ; `hasStoredData` ne dit pas si une stratégie tourne.

| Périmètre | Constat | Traitement |
|---|---|---|
| `dodash-paper-stop-container` | 8 instances de l’ancien banc, toutes `inactive` ; 8 objets `ContainerProbe` contenant des données | Candidats au retrait du calcul historique après validation. Conserver les preuves, ne pas détruire le namespace pour supprimer une ligne d’inventaire. |
| `dodash-paper-autonomous` | Version 1 en veille ; 0 instance, 0 objet à l’inventaire initial | Nouveau service à conserver. |
| `dodash-paper-agent` | 9 objets `TradingAgent` avec données | Examiner séparément l’état des sessions avant bascule. [L’API](../../apps/dashboard-api/cloudflare.config.ts) l’utilise et [l’agent](../../apps/agent/cloudflare.config.ts) utilise les données marché. Ce ne sont pas neuf conteneurs obsolètes. |
| `dodash-paper-dashboard`, `dodash-paper-dashboard-api`, `dodash-paper-mcp-market-data` | Chaîne d’utilisation du [tableau de bord](../../apps/dashboard/cloudflare.config.ts) | Ne pas retirer les services partagés. Vérifier les consommateurs et les lectures historiques après bascule. |
| `dodash-paper-lab`, `dodash-paper-abc-lab`, `dodash-paper-abc-endurance`, `dodash-paper-abc-dashboard` | Respectivement 2, 1, 1 objets avec données pour les trois laboratoires, plus une démo | Hors retrait automatique. Le [laboratoire](../../apps/agent/test/paper-lab/cloudflare.config.ts) partage une archive avec la collecte. |
| `dodash-paper-holdouts`, `dodash-paper-stop-cloud` | Aucun objet listé | Pas une preuve d’inutilité. Protéger notamment la [collecte prévue en janvier](paper-holdout-cloud-2026-12-19.md) et les archives R2. |

## Contrôle hors ligne du 27 décembre

Les listes des huit instances et des huit objets de `dodash-paper-stop-container` concordent avec celles relevées après le [dernier essai du banc](paper-stop-market-clock-remote-checkpoint-2026-12-26.md). Ce sont les **métadonnées** de l’inventaire, pas une comparaison des bases actuelles.

- Sept paires d’exports historiques avant/après cet essai et les deux téléchargements du huitième objet ont été relus hors connexion. Fichiers distincts, mêmes octets dans chaque paire, `PRAGMA integrity_check` réussi sur les 16 fichiers et sur les 16 restaurations en mémoire via SQLite `backup`. Schémas et lignes restaurés identiques aux sources. L’empreinte de la huitième paire correspond au [rapport publié](evidence-paper-stop-market-clock-remote-checkpoint-2026-12-26.json).
- Cinq paires montrent une alarme explicitement `NULL` (clé 1 de `_cf_METADATA`) ; les trois autres n’ont pas cette table. **Absence de table ≠ preuve d’absence d’alarme.** Ces fichiers temporaires ne constituent ni une archive pérenne ni une preuve de l’état courant. Refaire le contrôle sur des exports frais avant tout retrait.
- Dans `cf` 1.1.0, `containers applications instances` expose `get` et `list` seulement. `containers applications delete` vise l’application entière. Ne pas l’utiliser comme substitut. À la bascule, vérifier les opérations alors disponibles et distinguer une ligne d’historique inactive d’un calcul encore à arrêter.

## Conditions avant retrait

1. Obtenir la qualification technique puis un pilote paper de 24 h réconcilié indépendamment sur le remplaçant, avec supervision, reprise, arrêt et solution de repli disponibles. Vérifier que le service destiné à prendre la suite est réellement opérationnel. Une publication en veille ou un essai synthétique ne suffit pas.
2. Relever à nouveau les identités exactes, consommateurs, activités, alarmes, positions paper, réservations et sessions à reprendre. Ne pas laisser deux moteurs piloter la même session. Migrer les dépendances avant arrêt et vérifier les lectures du tableau de bord. Conserver ou exclure toute cible incertaine.
3. Exporter à froid et vérifier l’intégrité et la restauration des historiques nécessaires. Distinguer l’arrêt réversible d’une session, le retrait du calcul et la destruction définitive de données. Aucune suppression par préfixe. Si la plateforme ne permet pas de retirer une instance inactive isolément, ne pas supprimer son application ni son stockage en substitution.
4. Quand ces conditions seront remplies, identifier la liste exacte des instances réellement remplacées et préciser tout risque irréversible encore ambigu avant exécution. Comparer les inventaires, vérifier la continuité et consigner le résultat par cible. Aucune suppression automatique au changement de version.

Relevés : `cf workers scripts search`, `cf workers deployments list`, `cf containers applications list`, `cf containers applications instances list`, `cf durable-objects namespaces list` et `cf durable-objects namespaces objects list`. Aucun appel au moteur ou aux URL métier, aucune base ouverte pour cet inventaire. Les identifiants privés ne sont pas publiés.
