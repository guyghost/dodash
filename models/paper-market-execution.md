# P0.6a — Référence et horloge MARKET du rejeu paper

Statut : normatif (2026-12-19). Diagnostic local uniquement. Complément à [P0.5](paper-replay-parity.md), sans modification des conventions publiques du [backtest](backtest-run.md) ni de [l’agent](agent-runtime.md).

## Constat

Le [témoin P0.5](../docs/analysis/paper-replay-parity-2026-12-19.md) a 121 MARKET appariés dans chaque périmètre. Les 121 ont des heures différentes, 94 des références différentes. SOL, 29 novembre 11:05 UTC : clôture 69,825, ouverture suivante 69,83. La clé de décision T est commune, pas le moment où le livre change. Une correction du rapport après coup masquerait les effets sur les décisions suivantes.

Le [registre agent](../apps/agent/src/paper-order-store.ts) valide le fill MARKET à `cycle.triggeredAt`. Le [rejeu](../packages/backtest/src/replay.ts) attend la bougie suivante et utilise son début T. La [politique d’entrée](paper-signal-policy.ts) compare la clôture au dernier fill, avec seuil strict de trois bougies en 5 min. ETH le 7 décembre à 05:10 UTC suit une sortie MARKET décidée à 04:55 : 900 000 ms depuis T, 899 999 ms depuis T+1. L’écart d’horloge est donc testable indépendamment du prix.

## Résolution pure

```ts
resolvePaperMarketExecution({ mode, decisionClose, decisionPrice, wakeAt, intervalMs })
  → { kind: 'NEXT_OPEN' }
  | { kind: 'EXECUTE_NOW', referencePrice, executedAt }
  | { kind: 'INVALID', code: 'INVALID_MARKET_CLOCK' | 'INVALID_MARKET_PRICE' | 'INVALID_MARKET_MODE' }
```

Après approbation locale et consolidée d’un MARKET uniquement. `NEXT_OPEN` reste le témoin par défaut, sans lecture anticipée du prix futur. `PAPER_WAKE` reproduit la convention *simulée* de l’agent : prix de clôture admis, heure du réveil virtuel. Ce n’est ni un prix garanti sur une place réelle ni une recommandation pour le live. Pas de tolérance temporelle ajoutée. Le rejeu n’imite pas la latence d’une campagne non observée.

| Événement dans le pas du rejeu | Résolution | Effet |
|---|---|---|
| Refus ou aucune intention | inchangé | aucun débit, pas de nouvelle attente |
| LIMIT approuvée | chemin [P0.4](paper-passive-order.md) | réserver jusqu’à T+D, jamais de conversion MARKET |
| MARKET approuvé, `NEXT_OPEN` | attente | à la prochaine ouverture exécuter une fois ; sans suite, ne rien exécuter |
| MARKET approuvé, `PAPER_WAKE` | exécution dans le pas courant | broker puis publication du livre avant le produit suivant, sans entrée dans la file d’ouverture |
| Mode incompatible, donnée invalide ou échec broker | rejet du diagnostic | erreur fermée `INVALID_BACKTEST_CONFIG` ou `BROKER_FAILURE` ; pas de repli ni de résultat complet |

Aucune nouvelle transition durable : les machines de cycle, de limite et de risque gardent leur autorité. L’adaptateur local orchestre les deux passages et écrit des preuves distinctes. Le comparateur reste pur.

## Invariants

1. **M1 — Isolation.** `PAPER_WAKE` exclusivement sur `paperDiagnostic`, périmètres PRODUCT et PORTFOLIO A0 5 min avec NEXT_PRIMARY_CLOSE et poches signées. Pas de stratégie concurrente de sortie, funding, sous-bougies, P7, spot partagé ou live. Sans option, comportement historique strictement conservé, notamment sur le dernier créneau. Aucune mutation des archives, du broker commun, des preuves agent ni de sessions existantes.
2. **M2 — Causalité.** En mode miroir, T et le réveil sont des millisecondes entières sûres, T ≥ 0, D = 300 000, T ≤ réveil < T+D, clôture finie strictement positive. Nominal P0.5 : T+1 ms. Aucune lecture de la bougie suivante, même en fin de série. Le dernier MARKET autorisé peut donc être exécuté dans ce seul mode ; ni liquidation forcée ni règlement d’une dernière LIMIT.
3. **M3 — Unicité.** Règlement antérieur → décision → risque → broker → livre. Conserver le parent T, le sens, la quantité et l’identité de l’intention ; `executePaperOrder` seul applique slippage et frais taker. Une annulation PRIOR_STOP peut précéder une réduction MARKET unique sur la même ligne. Ne pas réexécuter au pas suivant. Un refus ne réserve rien. Aucun contournement du risque ou de la garde consolidée.
4. **M4 — Horloges.** `lastTradeAt` prend l’heure effective du fill, pas celle de la décision ni de la sauvegarde. L’évaluation de réentrée reste à la clôture ; ne pas arrondir, avancer l’horloge, ni changer le seuil. Distinguer equity de contrôle avant ordre et publication après fill (cash, position, prix moyen, PnL réalisé et UTC, frais, courbe, protection, exposition). Position soldée : protection supprimée. Ne pas harmoniser l’ancre passive à cette étape.
5. **M5 — Preuve.** Le témoin et le miroir partent indépendamment à plat. Documenter séparément les conventions MARKET des deux moteurs, horloge, empreintes de configuration économique commune, sources et traces. Un moteur ne lit jamais l’ordre de l’autre. Le comparateur vérifie les conventions réellement demandées ; son verdict reste `INCOMPLETE` avant `DIVERGENT` avant `MATCH`. Aucun décalage des lignes ni suppression de codes. Publier aussi les MARKET non appariés et les deux créneaux ETH ; un écart résiduel n’est pas une erreur de test en soi. Aucune activation automatique.

## Vérification requise

- **V1 / M1–M2** : valeurs invalides, bornes T, T+1, T+D−1, T+D, trou et mutation du futur. Dernier MARKET avec et sans miroir ; dernière LIMIT inchangée. Non-régression hors diagnostic et du témoin P0.5.
- **V2 / M3** : achat et vente, gap et absence de gap, frais 6 pb et slippage 2 pb, double contact long/short, refus local et consolidé, ordre des règlements, aucune double exécution à l’ouverture suivante.
- **V3 / M4** : minuit UTC, exposition publiée avant la poche suivante, équité et protections avant/après solde ; réentrée à 899 999, 900 000 et 900 001 ms. ETH 7 décembre : journaliser 04:55, 05:10 et 05:15 UTC dans les deux trajectoires ; isoler le filtre à entrées identiques.
- **V4 / M5** : 19 196 clés par périmètre et variante, témoin reproduit par empreintes de lignes, répétition et reprise identiques par moteur ; comparer prix, heures, ordres, soldes, stops et PnL sans attribuer tout l’écart au seul prix. Nouveau rapport local, aucun écrasement de P0.5.
