# Revue — Un seul moteur paper pour le marché, la journée et l’exploitation continue (2026-12-26)

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine du [modèle](paper-stop-autonomous.md). **Lancement non approuvé.**

- Un même moteur évite la divergence entre les scénarios, le pilote et le futur service. Les ordres et les frais restent fictifs ; un poste à plat ne valide pas une vente sur carnet public. Les lecteurs, preuves et droits des bancs à dates fixes ne sont pas réutilisables comme autorisation.
- Un seul propriétaire journalise les effets. Ne pas sérialiser la surveillance derrière le calcul de C ; ne pas non plus faire de la réception d’un résultat une publication. Le numéro de génération, les opérations rejetées, l’ordre avant/après clôture et le risque consolidé sont nécessaires même si les soldes finaux concordent.
- Le 31 janvier est une **option exclusive**, pas une réservation nouvelle. Le pilote exécute des stops fictifs ; le protocole de recherche les observe seulement. Sans arbitrage clair, aucun armement. Le 11 mars n’est qu’une borne inférieure pour un manifeste entièrement distinct.
- Les maxima internes ne garantissent pas la capacité du fournisseur. À une même échéance, quatre bougies et quatre carnets peuvent coïncider : huit requêtes face à [six connexions en phase initiale par invocation](https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections). Mesurer le départ réel ou bloquer, jamais antidater. Un budget indisponible, une IP partagée sans preuve ou un hébergement non chiffré interdisent le lancement.
- **Condition distante** : P2.1y n’autorise pas à lui seul un pilote. Vérifier le manifeste, la parité, le transport et la limite pondérée, le STOP hors du processus, la veille avec alerte, la récupération et les coûts sur la cible. Ni un simple `MATCH`, ni une case cochée ni l’accord d’implémentation ne valent accord d’exploitation.
- Pour le continu, valider la rotation sans trou, la conservation de la comptabilité et du risque, le plafond de coût et l’expiration sûre. Ne jamais enchaîner une seconde journée par défaut. Les contrôles V1–V3 et le rapprochement du pilote précèdent toute décision de mise en service.

## Revue de l’amendement du 2026-12-26 — Rejeu anticipé

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** avec V1–V4, sous réserve de validation humaine. Aucun nouvel essai ni lancement.

- Le [résultat distant](../docs/operations/paper-stop-market-clock-remote-2026-12-26.md) ne permet ni de localiser précisément le retard ni de qualifier la fermeture. Anticiper la vérification des préfixes réduit le travail restant après la dernière publication ; cela ne prouve pas que le CPU partagé tiendra la cadence. Mesurer la contention avant toute utilisation distante.
- Le vérificateur ne décide pas d’une opération financière. Une divergence ou une perte bloque la session ; un accord ne peut pas autoriser à lui seul une transition de lancement. Les décisions du cœur exigent des preuves liées au même journal. Refaire le calcul à froid après arrêt reste obligatoire.
- Le développement hors réseau peut avancer en parallèle de la qualification bloquée. Conserver les délais, la preuve de réception des accusés, le veto, la preuve durable d’arrêt et la condition distante `MATCH`. Ni les résultats partiels existants ni un futur succès local ne les remplacent.

## Revue de l’amendement du 2026-12-28 — P2.1z7

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE**. La [revue du profil partagé](paper-stop-autonomous-shared.review.md) accepte un risque d’interruption pour le DAY paper et non une suppression du budget interne, de la surveillance ou du veto. La sonde reste étrangère à l’économie et à `ARM`.

## Revue de l’amendement du 2026-12-28 — P2.1z10

Verdict : **APPROUVÉ POUR IMPLÉMENTATION LOCALE** sous réserve de validation humaine de la [journée anticipée](paper-stop-autonomous-early.review.md). Réutiliser le moteur, pas le droit de lancement. Tester les deux sens de substitution et le refus du calendrier historique, y compris après perte du propriétaire. La publication comme l’exploitation nécessitent un accord distinct.
