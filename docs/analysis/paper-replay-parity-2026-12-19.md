# P0.5 — Diagnostic local de parité, 19 décembre 2026

**PP6 non validé : DIVERGENT dans les deux périmètres.** Les 19 196 clés de chaque périmètre sont comparées, sans anomalie de couverture. Aucun déploiement ni changement de stratégie. [Modèle](../../models/paper-replay-parity.md) · [Revue](../../models/paper-replay-parity.review.md).

| Trajectoire | Agent | Backtest |
|---|---:|---:|
| Capital initial (USD) | 40 000 | 40 000 |
| Ordres proposés / refusés | 359 / 0 | 361 / 0 |
| Limites exécutées / expirées / annulées | 203 / 13 / 22 | 205 / 13 / 22 |
| MARKET exécutés | 121 | 121 |
| Frais (USD) | 56,13 | 56,27 |
| Cash = equity finale (USD) | 40 068,21 | 40 071,93 |
| PnL net réalisé (USD) | +68,21 | +71,93 |

Les résultats financiers sont identiques entre [P0.5a — poches indépendantes](evidence-paper-replay-parity-2026-12-19/PRODUCT.json) et [P0.5b — portefeuille synchronisé](evidence-paper-replay-parity-2026-12-19/PORTFOLIO.json) pour chaque moteur. Ne pas additionner ces deux expériences. Le backtest dépasse l’agent de **3,72 USD**, soit 0,93 point de base du capital initial. Le jeu a déjà servi à l’optimisation : cela ne démontre ni une rentabilité future ni le coût causal d’un écart particulier.

| Actif | Net agent USD | Net rejeu USD | Premier écart individuel UTC | Premier écart consolidé UTC |
|---|---:|---:|---|---|
| BTC | +9,20 | +9,27 | 30/11 14:15 règlement | 29/11 11:10 exposition |
| ETH | +13,33 | +15,11 | 29/11 17:20 règlement | 29/11 11:10 exposition |
| SOL | +23,45 | +24,96 | 29/11 11:05 règlement | 29/11 11:05 règlement |
| XRP | +22,23 | +22,58 | 29/11 11:05 règlement | 29/11 11:05 règlement |

## Où les trajectoires divergent

- **MARKET.** Premier écart global sur SOL le 29 novembre à 11:05 UTC : l’agent comptabilise l’achat à la décision (référence 69,825 ; réveil T+1 ms), le backtest au traitement de la bougie suivante (open 69,83 ; heure économique T). Les 121 paires de même produit, créneau parent et sens diffèrent en temps, 94 en référence (77,69 %). P95 de `10000 × abs(open/close − 1)` : 4,16 pb. Le rapprochement `pairedMarkets` est secondaire : aucun fill n’est déplacé pour la comparaison chronologique.
- **Protection.** Sur 203 paires passives exécutées, 162 présentent une protection des deux côtés au règlement. L’extrême diffère immédiatement 73 fois et le stop 10 fois. Après actualisation, les écarts observés quand les deux protections existent sont respectivement 0 et 4. Exemple XRP, parent `1795958400000`, même taille et même fill 0,92921 : extrême initial 0,94203 contre 0,929302921 ; après actualisation, même extrême mais stops 0,939674925 et 0,9388887002. Examiner ensemble l’ancre de prix et le moment du calcul du stop.
- **ETH.** Deux limites exécutées uniquement en backtest, décisions du 7 décembre à 05:10 (achat) et 05:15 (vente) UTC. L’agent n’a pas proposé ces ordres ; ce ne sont pas deux refus de risque. Ne pas attribuer cet aller-retour à une cause unique sans rejeu contrôlé.
- **Propagation.** 18 129 lignes divergent en individuel et 18 136 en consolidé. Un écart de cash persiste même sans nouvel ordre : ces chiffres ne comptent pas des transactions. 84 lignes diffèrent sur l’ordre, 23 sur les signaux. Le code `RESERVATION` inclut l’exposition brute en multi. Les plafonds consolidés (20 000 USD bruts, 1 000 USD de perte journalière) ne provoquent aucun refus historique ; leur effet est testé sur scénarios contraints.
- **Reprise.** Par périmètre, 227 interruptions après admission et 203 après commit avant réhydratation, une interruption au plus par cycle. Relecture SQLite sans divergence de trace par rapport au passage continu, et second backtest identique. [Preuve individuelle](evidence-paper-replay-parity-2026-12-19/PRODUCT-recovery.json) · [Preuve consolidée](evidence-paper-replay-parity-2026-12-19/PORTFOLIO-recovery.json). Il s’agit d’injections de panne dans le processus local, pas de redémarrages d’un service distant.

## Reproduire

Node 22.23.3, pnpm 11.23.0, SWI-Prolog 11.0.3, Vitest 4.1.11. Depuis la racine avec les dépendances installées :

```sh
pnpm --filter @dodash/models build
pnpm check
out=$(mktemp -d)
PAPER_PARITY_REPORT="$out/report" pnpm --filter @dodash/agent test scripts/paper-parity-run.test.mjs
# Depuis P0.6a, les versions de sources et le manifeste ont évolué : comparer les traces.
node -e 'for (const s of ["PRODUCT","PORTFOLIO"]) require("node:assert/strict").deepEqual(require(`./docs/analysis/evidence-paper-replay-parity-2026-12-19/${s}.json`).traceHashes, require(`${process.argv[1]}/${s}.json`).traceHashes)' "$out/report"
```

Le [pilote](../../apps/agent/scripts/paper-parity-run.test.mjs) exige un répertoire de sortie inexistant. Les JSON contiennent les SHA-256 de l’archive, des paramètres, des fichiers sources sélectionnés (`versions`, `diagnosticVersion`) et des lignes ordonnées avant agrégation (`traceHashes`). Ce ne sont pas des identifiants de déploiement. Archive Hyperliquid 5 min du 28 novembre au 15 décembre 2026 : `f6cf5d65d563e21c216b51777fd36173b0bfc10ad8b2ddda7af23286f34e18cc`.

Les deux moteurs reçoivent les mêmes fenêtres glissantes de 200 bougies, avec indicateur précédent, BTC en premier, paramètres économiques A0_5M_LIVE et convention NEXT_PRIMARY_CLOSE. Le cache commun utilise les prédicats Prolog du dépôt sous SWI, comparés à Tau sur échantillons, pas sur toutes les fenêtres. Ce n’est pas la préparation incrémentale historique. L’interpréteur, le broker et les écritures d’ordres SQLite sont réels ; horloge, ordonnanceur, bougies et cotation de contrôle (clôture de décision) sont locaux, sans carnet ni IA. Les checkpoints sans ordre ne simulent pas toutes les écritures du service. Le rejeu synchronisé conserve quatre poches signées et sa propre garde consolidée, sans reprendre les décisions de l’agent ni remplacer le rejeu spot à cash partagé.

## Vérification du protocole

- **V1** : `parity-input.test.ts` (empreinte, grille, OHLCV), `parity-indicators.test.ts` (Tau, mutation future), `parity-agent.test.ts` (préfixe, désalignement), `paper-replay-parity.test.ts` (entrées incompatibles).
- **V2** : `parity-replay.test.ts` (non-contact, gap, double contact long/short, BTC, minuit, dernière limite), `passive-store.test.ts` PR2/4 (réveil tardif).
- **V3** : `paper-replay-parity.test.ts` (seuils, PnL final identique, horloge), `parity-replay.test.ts` (ancre, MARKET avec et sans gap), `parity-agent.test.ts` (coûts maker/taker).
- **V4** : `parity-replay.test.ts` (plafond, deuxième poche, perte journalière et réduction), `parity-agent.test.ts` (refus consolidé), `paper-replay-parity.test.ts` (premier écart, cash partagé exclu).
- **V5** : `paper-parity-run.test.mjs` et `parity-agent.test.ts` (reprise et répétition), `paper-replay-parity.test.ts` (zéro ordre, trace absente), `paper-signal-policy-replay.test.ts` et `multi-product-replay.test.ts` (non-régression hors diagnostic). Archives antérieures inchangées.

Suite recommandée, à modéliser et revoir séparément : fixer une convention MARKET commune, tester l’ancre de protection à convention constante, puis isoler les deux décisions ETH et répéter les deux périmètres avant toute activation.
