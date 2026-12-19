# P1.7b — Rejeu économique A/B/C sans interception de l’allocateur

Statut : normatif (2026-12-19). Simulateur uniquement, pas de lancement continu.

## Constat

Les reçus `HOLD` et `RISK_REFUSED` du [coordinateur](paper-abc-parallel.md) vérifient une barrière transactionnelle, pas le rendement. Le [banc historique](../apps/agent/scripts/paper-abc-sandbox.mjs) remplace deux fonctions sous Vitest. Extraire une décision portable et la brancher sur le moteur de rejeu, sans l’exposer sur l’agent actif.

## Résolution pure

`resolvePaperAbcEconomic(arm, configHash) → {shortEntry, atrAdaptiveTrailing} | INVALID`. Seulement A, B et C du [manifeste](paper-abc-holdout.json). Configuration expérimentale absente → chemin historique intact. Interdire la substitution de paramètres à la carte. Déclencher le rejeu seulement sur l’archive descriptive de décembre ou une fixture de contrôle dédiée.

- `SIMULATION_REQUESTED` vérifie le périmètre et les empreintes. A conserve A0, B applique le [veto](paper-short-entry.md), C ajoute uniquement `protectionOptions.atrAdaptiveTrailing`. Ni `atrAdaptiveMode`, ni break-even, ni sortie temporelle. Aucun nouvel état de trading, `failed` et `halted` exigent `RESET`.
- `ALLOCATION_COMPLETED` : après MAX et dimensionnement, avant risque, une vente nette à plat dont breakout est le seul contributeur passe au chemin `NO_ACTION` pour B/C. Compter l’omission séparément ; ne pas promouvoir les signaux minoritaires. Quantité absente, configuration incohérente ou intentions multiples → erreur fermée. Aucune intervention sur réduction ou protection prioritaire.
- `REPLAY_COMPLETED` : réconcilier les traces de chaque portefeuille avec l’oracle gelé, répétition indépendante. `MISMATCH` bloque toute conclusion. Ne pas écrire les résultats dans le journal synthétique ni les présenter comme campagne.

## Invariants

1. Aucun changement des entrées publiques de l’agent, du risque ou des configurations par défaut. Le miroir de portefeuille passe les options du bras à ses quatre poches, sans état global. Le rejeu multi-produit hors miroir reste inchangé.
2. Coûts, timing et protections identiques à P1.6. Seules les trois variantes préenregistrées sont admissibles. Les interceptions Vitest historiques restent un oracle externe ; le nouveau chemin fonctionne sans elles.
3. La phase suivante P1.7c exige une revue propre pour le flux continu, les livres économiques durables, les limites et l’arrêt. Ne pas utiliser janvier comme terrain de test.

## Vérification requise

- V1 : validation stricte des paramètres, bras permutés, matrice des omissions, confluence et réduction.
- V2 : rejeu hors Vitest des trois bras deux fois, 19 196 observations par bras ; comparer empreintes des lignes, omissions et PnL aux preuves P1.5, dont B commun aux deux études. Vérifier le chemin sans option.
- V3 : sur Cloudflare, tests synthétiques de la décision économique avec véritable allocation et protection. Signaler séparément le rejeu historique local qui dépend de SWI-Prolog.
- V4 : régression du comparateur existant et références immuables. Expliquer les changements d’empreinte du code sans neutraliser la comparaison des traces.
