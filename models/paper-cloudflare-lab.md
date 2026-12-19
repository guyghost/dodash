# Vérification Cloudflare de P1.6a et P1.7a

Statut : normatif (2026-12-19). Extension de test uniquement, soumise à accord humain.

## Constat

Le mode paper déploie des applications existantes. Les remplacer ne vérifie ni le [planificateur](paper-holdout-schedule.md) ni la [barrière ABC](paper-abc-parallel.md), absents de leurs points d’entrée. Un seul Worker de test dédié `dodash-paper-lab`, versionné, héberge les deux scénarios sans liaison avec ces applications. La validation macOS des fichiers et du plist reste locale.

## Résolution et effets

Aucune nouvelle décision de campagne. Les mêmes machines XState utilisent une horloge de test, des réponses factices, trois acteurs simulés et un Durable Object SQLite dédié. `POST /verify` sur workers.dev, protégé par un secret de test aléatoire temporaire transmis en en-tête uniquement ; sans authentification ou après expiration, refus avant tout appel au stockage. Pas de paramètres, données, horloge ou sélection de scénario fournis par le client. Aucune route de campagne publique. L’accès du test expire au plus tard une heure après sa préparation. Aucun secret de trading, cron ou accès réseau sortant.

1. `VERIFY_REQUESTED` autorisé → exécuter les contrôles de calendrier sur les deux études, puis les contrôles SQLite à clé fixe par version. `VERIFIED` uniquement si toutes les assertions sont satisfaites. Sinon `VERIFICATION_FAILED` sans détail sensible. Les états `failed` et `halted` des machines exigent toujours `RESET`.
2. `VERIFY_REPEATED` → relire l’état durable, refuser les collisions, vérifier l’absence de nouvel effet sur rejeu. Ne jamais réinitialiser silencieusement un test échoué. Réponse limitée aux compteurs, statut synthétique et identifiant de version.
3. Un déploiement de validation ne vaut ni installation du LaunchAgent, ni autorisation de collecte, de campagne continue ou de déploiement des Workers actifs. Pas de publication de résultats financiers.

## Vérification requise

- V1 : vérifier le nom libre, les liaisons et la compilation avant déploiement. Vérifier le refus sans secret et la concordance du numéro de version servi.
- V2 : sur Cloudflare, deux calendriers, aucune capture anticipée, indisponibilité puis succès, répétition et expiration. Aucune bougie réelle.
- V3 : sur Cloudflare, douze décisions par lot synthétique, refus de commit partiel, rollback, reprise après résultat incertain et nouvelle requête sans double insertion. La fidélité économique V4 de P1.7 reste un contrôle séparé.
