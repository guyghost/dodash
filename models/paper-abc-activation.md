# P1.9c — Préparer et contrôler le démarrage privé A/B/C

Statut : normatif (2026-12-20). Proposition soumise à validation humaine. Ni déploiement ni armement.

## Constat

Les [deux observations publiques](../docs/operations/paper-abc-public-2026-12-20.md) démarrent chacune à plat. Les relancer toutes les cinq minutes perdrait positions et réservations. Le [pilote](paper-abc-pilot.md) ne sait pas armer ; `ready` est un constat daté, non une permission permanente. Son entrée `PRIVATE_VERIFIED` suppose une vérification externe : elle n’authentifie pas un objet envoyé par un client. Les six preuves de la cible restent absentes. La compatibilité locale de Node 26 n’atteste pas le moteur du Worker.

## Résolution pure et machine XState v5

`resolvePaperAbcActivation({state, event, now, candidate, artifact, receipts, storage}) → {state, code, effect}`. Nouvelle machine privée, distincte de la commande hors ligne et du coordinateur synthétique. Cœur sans I/O ; l’adaptateur privé vérifie l’origine des preuves et fournit les identités observées, jamais extraites d’une requête publique. Première livraison limitée à une simulation locale injectée, sans accès réseau ni capacité d’armer un run réel.

- `idle + PREPARE → checking / READ_PROOFS`. Lire en une vue cohérente la cible, l’identité de l’artefact exécutable et les reçus. `UNAVAILABLE → blocked / MISSING_EVIDENCE`, jamais de succès par défaut. `CHECKED` valide le manifeste [P1.9](paper-abc-pilot.ts), la grille et les six preuves via le résolveur existant. Configuration incompatible, horloge régressive ou mode autre que `PAPER_ONLY` → `failed / INVALID_CONFIG`. Preuve manquante, périmée ou de portée différente → `blocked / MISSING_EVIDENCE`. `blocked + RECHECK` exige des preuves nouvelles. Dossier complet → `ready / NONE`, sans déclencheur.
- Chaque reçu doit lier le run, l’empreinte du candidat, le code réellement exécuté, sa configuration moteur, la cible privée, son schéma, sa date de vérification et son expiration. Présenter au pilote uniquement les reçus valides de cette même identité ; validité commune jusqu’à la première expiration exclue. Exiger une preuve unique par contrôle et l’approbation finale liée aux cinq autres. Changer le code ou le profil invalide le dossier, même si les constantes financières sont inchangées.
- `ready + ARM` uniquement sur commande humaine privée distincte, avant le 2 février 2027 00:00 UTC. `→ rechecking / READ_PROOFS` : relire les six preuves, l’horloge et le stockage, comparer au dossier approuvé. `NOT_AUTHORIZED` sans effet pour un appel de test sur la cible réelle, une commande non authentifiée ou une autre identité. `EXPIRED → blocked` sans création. Stockage non vierge, tombstone ou version différente → `CONFLICT → halted`. Aucun autre état n’accepte `ARM`.
- `REVALIDATED → initializing / INIT_ONCE` : transaction unique sous clé de run avec comparaison du dossier, de la borne temporelle et de l’absence de STOP. Inscrire le manifeste et les trois livres neufs, révisions et curseur à zéro. `INIT_OK → waiting`. `INIT_UNKNOWN → recovering / READ_CONTROL` : état complet identique → `waiting`, absence certaine → `blocked` exigeant une nouvelle revue, fragment ou conflit → `halted`. Lecture impossible → rester `recovering`, aucune répétition automatique. Un STOP reçu pendant cette phase est prioritaire après rapprochement.
- `waiting + TICK` suit le [contrat continu](paper-abc-continuous.md), sur stockage exclusivement C3. Ni horloge décalée ni redémarrage à plat. `STOP` privé durable y compris avant initialisation ; invalide toute préparation et interdit l’écriture suivante. `failed` et `halted` stables jusqu’à `RESET` humain après rapprochement ; conserver preuves et marque d’utilisation, aucun réarmement du même run. `ended` terminal sans liquidation.

## Invariants

1. `MANIFEST` lie binaire, dépendances et profil numérique ; `NUMERIC_PARITY` exige les empreintes exactes V1 sur les 144 lots du moteur cible, indicateurs compris, sans arrondi. Pas d’option Node présumée disponible sur un Worker.
2. `WATCH` exige une surveillance indépendante de la cible et une preuve d’incident puis reprise ; `STOP` exige arrêt persistant et veto avant transaction ; `BUDGET` exige limites et coût validés pour 8 064 lots, pas l’estimation d’un petit banc ; `APPROVAL` reste une décision humaine distincte. Aucune preuve locale n’autorise la production.
3. A, B, C isolés, 40 000 USD fictifs chacun. Même clôture pour les douze décisions ou aucune. À curseur durable commun uniquement, calculer avec les conventions [existantes](../apps/agent/scripts/breakout-stats.mjs) PnL net, réalisé, latent, frais, drawdown maximal, trades clos, taux de réussite (nul au sens `null` sans clôture), positions et ordres en attente. Ne pas soustraire deux fois les frais. Aucune rétroaction de ces indicateurs sur les stratégies.
4. Aucun accès au courtage, aux campagnes existantes, à janvier ou à la démo. Aucun changement des règles financières, du calendrier, du journal synthétique ni de l’oracle. Aucune décision déléguée à un LLM.

## Vérification requise

- V1 — Chaque preuve absente, dupliquée, expirée à la borne, étrangère ou remplacée entre préparation et armement ; refus d’un dossier local sur la cible et d’une approbation réutilisée. Aucun appel marché avant `waiting`.
- V2 — Premier instant interdit, version modifiée, deux commandes concurrentes, STOP avant et pendant initialisation, panne avant/après écriture, fragment et reprise après indisponibilité. Zéro ou trois livres initiaux, aucun second démarrage.
- V3 — Sur une identité de répétition distincte, SQLite local, réponses injectées et réveils à froid : raccord, position ouverte, réservation passive, règlement différé, dernier lot sans liquidation, alertes indépendantes et refus de statistiques sur révisions différentes. Comparer les métriques aux traces économiques de référence.
- V4 — Réexécuter les refus `ARM` du pilote hors ligne et du banc synthétique. Aucun déploiement, appel d’ordre ou déclencheur permanent pendant cette livraison.
