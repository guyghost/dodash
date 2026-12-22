# P2.1e — Observation C / FAST_5 / FAST_15 sur 24 heures

Statut : normatif (2026-12-22). Préenregistrement et répétition économique locale. Activation publique distincte, non autorisée par la répétition.

## Constat

[Le pilote BTC](../docs/analysis/paper-stop-pilot-2026-12-22.md) a fourni 12 observations rapides et 4 lentes sans contact. Son autorisation est consommée. [P2.1c](paper-stop-feed.md) ne couvre que quatre publications et une position SOL sur grille synthétique. La [semaine](paper-stop-campaign.md) n’a vérifié que la capacité. Aucun de ces parcours ne doit autoriser ou simuler silencieusement une journée de marché.

## Calendrier et résolution pure

`STOP_DAY` : `STOP-C-20270131-v1`, PAPER_ONLY, C et paramètres P1.7c figés, 10 000 USD par poche BTC, ETH, SOL et XRP. Première journée UTC libre avec 200 bougies d’échauffement après ABC_EXPERIMENT : du 30 janvier 2027 à 07:20 UTC au 31 à 00:00 pour l’échauffement, débuts de décision du 31 à 00:00 inclus au 1er février à 00:00 exclu. Clôtures 00:05 à 00:00 inclus, échéance +60 s, dernière à 00:01. Aucun L2 avant publication effective ni au-delà du 1er février 00:00. Le dernier calcul règle la dernière bougie sans liquidation forcée. Contrôler les bornes y compris échauffements et dernier réveil contre BREAKOUT_HOLDOUT, ABC_HOLDOUT, ABC_EXPERIMENT, ABC_CONTINUOUS et STOP_CAMPAIGN. Ni glissement ni recherche d’un signal favorable.

`preparePaperStopDay(now)` → `blocked/MISSING_EVIDENCE`, `EXPIRED` dès le début, `INVALID_CONFIG` si conflit ou horloge invalide. Manifeste canonique et empreinte, six preuves propres à la journée : artefact, parité numérique de la cible, veille indépendante, STOP durable, budget réseau partagé et accord de lancement. Aucun transfert de preuve. `resolvePaperStopDay(state,event)` et `paperStopDayMachine` XState v5, session locale distincte. Codes fermés.

- `idle + SIMULATE` sur horloge injectée avant le début → `waiting`. `ARM` toujours refusé sans effet réseau. `TICK` avant l’échéance sans effet, à échéance → `pending` avec réservation de quatre demandes simulées. Retard d’un intervalle complet ou `RATE_LIMIT` ou `RECOVER` en vol → `halted`, sans relance. `COMMIT` avant l’échéance suivante uniquement pour la révision, la clôture, quatre décisions C et les compteurs valides du lot ; retour `waiting` ou `ended` après 288. `STOP` prioritaire ; incohérence d’identité, séquence, horloge ou plafond → `failed`. Veto stables jusqu’à `RESET` hors session, pas de réutilisation d’un journal.
- Répétition locale `SYNTHETIC_ONLY` : moteur C Node 22 incrémental réel sur 288 pas, livre initial à plat. Générer les 200+288 bougies à partir de la fixture synthétique P2.1b prolongée, jamais de prix réels déplacés ; premier lot 201 puis raccord + une bougie. Publication simulée à clôture +60 001 ms. Journal SQLite séparé, création exclusive, transactions, séquences et empreintes chaînées des événements et livres. Reprise depuis un préfixe vérifié après un pas validé, sans recalcul des décisions. Rapport lisible hors ligne sans écriture. Ne pas exposer un mode de lancement public.
- Suivre les entrées FILLED et protections, jamais les réservations. Réutiliser la continuité avec une borne interne dédiée à la journée sans élargir les API historiques à deux et quatre clôtures. Ancienne protection jusqu’à nouvelle publication ; un carnet synthétique par créneau utile et produit, 15 s strictement partagé, aucun après les deux contacts. Scénarios prédéfinis selon le rang d’ouverture : franchissement durable, rebond, aucun contact, trou, profondeur insuffisante. Aucune consultation du règlement futur pour construire les prix. Les scénarios absents du parcours sont testés séparément. Pas de contact imputé après la fin.
- Bilan passif à la sortie intégrale C vérifiée : net signé sur prix bruts moins commissions réelles, VWAP sur quantité entière et 6 pb de frais simulés pour l’alternative. Écart = quantité signée × (VWAP − sortie C) + frais de sortie C − frais simulés. Séparer avantages et manques à gagner ; comparer sur les mêmes paires, uniquement si les deux premiers contacts sont chiffrables sans trou et reçus strictement avant le règlement. Motifs fermés pour trou, absence, profondeur ou retard ; agrégats comparatifs `null` sans paire. Positions résiduelles et intentions distinctes. Un seul jour, même complet, reste descriptif.

## Invariants

1. 288 lots et 1 152 décisions. Maximum 1 152 requêtes de bougies (3 100 lignes) et 69 120 L2, soit 70 272 requêtes théoriques. Sous-échantillon 15 s sans coût supplémentaire. La répétition n’émet aucune requête et ne constitue pas un budget validé sur cible.
2. Aucun accès aux archives réservées, ordre, secret, changement de stratégie, déploiement, minuterie permanente ou armement. Cette répétition ne remplace ni la réservation durable de chaque appel réel ni la supervision sur cible. Le lancement effectif exige une nouvelle revue des preuves et une autorisation explicite, avant la fenêtre.
3. Les mesures synthétiques n’établissent aucun avantage financier. Aucun réglage, aucune promotion automatique. Conserver les commandes, modèles et résultats historiques.

## Vérification requise

- V1 — bornes, exclusions, échéances et plafonds, refus d’armement, STOP, retard, erreurs et parité cœur/acteur ; non-régression des relais historiques.
- V2 — moteur C sur les 288 pas, reprise transactionnelle après interruption, refus d’écrasement et d’altération, bilan relu à l’identique, contrôle indépendant du journal et des volumes.
- V3 — LONG/SHORT, renouvellement, prix et frais, gains et pertes, trous, profondeur insuffisante, limites de temps, positions ouvertes et absence de paire. Rapport français, limites et régressions.
