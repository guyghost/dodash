# P1.3 / P1.4 — Limites P7 journalières et sorties A0 cinq minutes

**Deux diagnostics indépendants, aucune modification des décisions.** Données Hyperliquid déjà utilisées le 15 décembre. Il s’agit de reconstitutions hors ligne, pas de l’état d’agents déployés.

## P1.3 — Un achat P7 reste possible après une perte collective importante

Le [profil quatre actifs](../../apps/agent/scripts/p7-daily-multi.config.json) et le [profil historique BTC/ETH](../operations/paper-p7-start.json) déclarent 10¹² USD pour les plafonds de notionnel et d’exposition et pour la perte consolidée. Ce n’est pas un oubli dans un JSON : la [validation mono et multi](../../apps/agent/src/configuration.ts) impose au moins 10⁹ USD sur ces champs en paper. La [politique](../../models/target-exposure.md) dimensionne directement sur l’équité locale, sans levier ni short, et contourne l’allocateur : `maxDecisionNotional` n’est pas un plafond P7. Les paramètres SL/TP ne sont pas des stops P7 exécutés en paper.

- L’[interpréteur](../../apps/agent/src/interpreter.ts) applique aux achats le pire du PnL local et de la variation de la bougie, avec un seuil de 2 500 USD par actif. Les réductions échappent à cette porte et à l’admission portefeuille. Le [risque courant](../../packages/risk/src/risk.ts) exempte également les vraies réductions des plafonds de notionnel, contrairement à la justification historique du §5.5. Le kill switch reste prioritaire.
- La [machine portefeuille](../../models/multi-product-portfolio.machine.ts) additionne les valeurs publiées par produit, sans garantir une clôture commune avant le premier achat. Réduire les plafonds ne suffirait donc pas, même en levant la garde de validation.

### Mesure sur B2_P7_4PAIRS_HL

Reproduction de la [campagne B2](paper-optimization-2026-12-15.md) : 2 037 jours, 647 ordres, 1 762,97 USD de frais, équité finale 90 851,16 USD pour 40 000 USD initiaux. Le rejeu B2 utilise le risque individuel, pas une simulation de l’orchestrateur déployé. Aucun rejet local. Sur 337 achats, **49 dépassent 10 000 USD** au prix de décision ; maximum 39 578,17 USD. Exposition maximale après exécution : 109 045,06 USD ; elle n’a pas dépassé l’équité. Un plafond fixe au capital initial modifierait donc le réinvestissement.

| Perte cumulée avant les ordres du jour, au moins | Jours | Achats exécutés | Ventes exécutées |
|---|---:|---:|---:|
| 2 500 USD | 58 | 8 | 32 |
| 5 000 USD | 10 | 0 | 9 |
| 10 000 USD | 1 | 0 | 1 |

Seuils emboîtés, pas des simulations de blocage. Somme des quantités antérieures × variations de clôture sur les quatre actifs, avant frais du jour. Le 10 décembre 2024 à 00:00 UTC, cette somme atteint −4 943,60 USD ; BTC, ETH et SOL achètent pour 4 686,27 USD au total. Le 11 octobre 2025 à 00:00 UTC, elle atteint −13 057,17 USD sans achat. **Une interdiction d’achat ne plafonne pas la perte de marché déjà subie.**

## P1.4 — Sorties A0 sur cinq minutes

Empreinte de la trace miroir identique au [témoin A0](paper-breakout-comparison-2026-12-19.md). Classification par règlement final, pas par cause de sortie. Les MARKET après annulation prioritaire sont isolés des autres MARKET. PnL net du cycle complet, frais inclus.

| Sortie | Clôtures | Pertes | PnL total (USD) | Perdantes avec gain net antérieur simulé |
|---|---:|---:|---:|---:|
| LIMIT | 41 | 5 | +165,83 | 3 |
| MARKET après `PRIOR_STOP` | 22 | 3 | +71,14 | 2 |
| Autre MARKET | 99 | 62 | −168,77 | 20 |
| Total | 162 | 70 | +68,21 | 25 |

Parmi les 70 perdantes, 36 avaient présenté un gain latent à une clôture intermédiaire sans ordre en attente, hors bougie d’entrée et de sortie. Pour 25, au moins une de ces clôtures restait positive après vente ou rachat MARKET simulé par le broker sur une copie du livre (2 pb de glissement, 6 pb de frais). Ces 25 positions ont finalement perdu 84,20 USD. **Ce montant n’est pas un gain récupérable estimé** : on ne sait pas identifier le meilleur moment à l’avance. Les gagnantes pourraient aussi être écourtées. Le type d’ordre dépend du contexte : ne pas remplacer systématiquement MARKET par LIMIT et ne pas désactiver les stops.

## Reproduction locale

[Mesures et assertions](../../apps/agent/scripts/paper-risk-observations.test.mjs), sans nouvel accès marché, campagne prospective ni changement du moteur :

```sh
pnpm --filter @dodash/models build
pnpm check
PAPER_RISK_OBSERVATIONS=1 pnpm --filter @dodash/agent test scripts/paper-risk-observations.test.mjs test/target-exposure-runtime.test.ts --reporter=verbose
```
