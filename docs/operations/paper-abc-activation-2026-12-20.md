# P1.9c — Préparation du démarrage continu, 20 décembre 2026

**Non armé.** [Modèle proposé](../../models/paper-abc-activation.md) et [revue](../../models/paper-abc-activation.review.md). Aucun changement distant ni nouvelle collecte. Ne pas planifier la [commande d’observation ponctuelle](paper-abc-public-2026-12-20.md) : elle ne conserve pas les positions.

## Reproduction locale

Depuis Node 22.23.3, dépendances compilées et SWI-Prolog 11.0.3, avec le chemin local de Node 26.15.1 :

```sh
node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node
node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node --compat-v1
node packages/backtest/scripts/paper-abc-economic.mjs --incremental
node apps/agent/scripts/prepare-abc-pilot.mjs
```

Exécuter séparément : les codes de sortie observés sont respectivement **1, 0, 0, 2**.

- Profil standard : le [diagnostic](paper-abc-pilot-2026-12-20.md) reste reproductible. Quatre écarts d’empreinte des décisions (4, 46, 63, 110) sur 144 lots, 15 confiances concernées, toutes `NO_ACTION`.
- Profil de diagnostic `--compat-v1` : l’exécutable enfant Node 26 (V8 14.6.202.34-node.59) reçoit `--no-use-std-math-pow`. Les six empreintes par lot correspondent exactement à V1, soit 144 lots, 1 728 décisions, 152 opérations et 14 omissions. Le rejeu utilise SWI ; Tau recalcule séparément les 16 fenêtres de 200 bougies des quatre lots concernés et donne les mêmes indicateurs. Aucune modification de l’oracle, du calibrage ou des options par défaut. Ce drapeau V8 est spécifique au moteur testé, pas une solution prouvée pour workerd. Ne pas en déduire un reçu `NUMERIC_PARITY`.
- Rejeu économique : deux passes sur l’archive de décembre, dont une avec désérialisation JSON à chaque clôture. Les 4 799 états par portefeuille concordent, ainsi que les 19 196 décisions par bras, les omissions et les statistiques par actif. Pas de simulation d’une panne SQLite dans cette commande. Le rapport expose `portfolio` et `byProduct` en plus des empreintes.

| Bras | Net USD | Frais USD déjà déduits | Trades clos | Gagnants | Drawdown maximal |
|---|---:|---:|---:|---:|---:|
| A | +68,21 | 56,13 | 162 | 56,79 % | 0,1804 % |
| B | +97,00 | 38,39 | 116 | 61,21 % | 0,1501 % |
| C | +119,85 | 35,85 | 113 | 63,72 % | 0,1507 % |

Résultats historiques descriptifs, 40 000 USD fictifs par bras. Rien ne permet de promouvoir une variante sur ces seuls résultats.

## Avant tout démarrage

Candidat `ABC-20270202-v1`, empreinte `0177ac383a6db9d61f221d19b160416fb0a649e9ed234ce8db322be27c8d9bad`. Préparation `blocked / MISSING_EVIDENCE` : binaire et manifeste, parité exacte, supervision indépendante, arrêt durable, budget et approbation sur la même cible restent à attester. Une répétition locale ne délivre aucun de ces reçus. Le [calendrier](../../models/paper-abc-continuous.md) exige un armement avant le 2 février 2027 à 00:00 UTC, première clôture à 00:05, première lecture au plus tôt à 00:06. Aucun déclencheur configuré.
