# P1.2 — Confirmation directionnelle des entrées breakout

Statut : normatif (2026-12-19). Proposition de diagnostic local, non activée. [Politique paper](paper-signal-policy.md) · [Comparaison P1.1](../docs/analysis/paper-breakout-comparison-2026-12-19.md).

## Constat

La suppression totale de breakout a réduit le recul maximal mais aussi le PnL net sur la fenêtre descriptive (−24,30 USD). Le filtre paper actuel exclut déjà les cassures faibles et le régime opposé, mais permet certaines entrées neutres. Hypothèse unique : exiger pour breakout le régime favorable déjà utilisé par la politique, plutôt que supprimer la stratégie. Aucun seuil choisi sur les résultats par actif.

## Résolution pure

`resolvePaperBreakoutRegime({mode, side, strategyId, positionSide, timeframeMs, indicators}) → KEEP | SKIP_BREAKOUT`. `OFF` par défaut. Dans la seule expérience locale `DIRECTIONAL`, à plat en 5 minutes, après la sélection ordinaire de `filterPaperEntrySignals` et avant allocation :

- `BUY` breakout : conserver si `plusDi > 1,25 × minusDi`, `trendStrength >= 20` et `emaFast >= emaSlow` ;
- `SELL` breakout : conserver si `minusDi > 1,2 × plusDi`, `trendStrength >= 15` et `emaFast < emaSlow` ;
- si des indicateurs nécessaires manquent ou ne sont pas finis, ne pas admettre cette entrée. Réutiliser une définition commune des prédicats existants ; le minimum ADX 18 et tous les autres contrôles initiaux restent applicables. Les conditions ci-dessus ne peuvent jamais accorder une entrée déjà refusée.

`ENTRY_FILTERED` conserve ou retire uniquement l’entrée concernée ; l’allocation existante reçoit la liste restante, éventuellement vide. `PRIOR_STOP_REQUIRED` continue à court-circuiter toute stratégie. Aucun effet réseau, ordre réel, nouvel état durable ou modification de `failed`, `halted` et `RESET`.

## Invariants

1. Préserver les signaux bruts, l’évaluation de la confluence EMA, le sizing des autres signaux, les sorties, stops et réservations. Aucun filtre sur une position ouverte. Ne pas activer le [filtre générique](backtest-regime-gating.md) qui modifierait plusieurs stratégies.
2. Un seul bras exploratoire face à A0 complet, sans sélection par produit. Exécutions indépendantes agent local et miroir, mêmes conditions P0.6f, vérification `MATCH` et répétition. Pas de changement de configuration publique ni de campagne active.
3. Seule l’archive descriptive du 15 décembre est autorisée. Ne pas lire le [holdout P1.1b](paper-breakout-holdout.md), ni lui ajouter un troisième bras. Une confirmation ultérieure exige une fenêtre distincte réservée à l’avance.
4. Publier nombre de cassures écartées par direction et par actif, première décision modifiée, PnL net, drawdown, PF, exposition, rotation et frais, y compris si aucune entrée ne change. Aucune promotion automatique.

## Vérification requise

- V1 : `OFF` identique à A0 ; égalités DI, EMA et ADX, données manquantes, régimes neutres et opposés, SELL sous ADX 18 toujours refusé.
- V2 : signaux simultanés avec EMA, RSI ou HOLD ; aucune réactivation ni modification de confiance ou taille des survivants ; aucune incidence sur clôture ou réduction prioritaire.
- V3 : contrôles P1.1 identiques, parité et répétition des deux moteurs sur les quatre actifs, absence d’accès à l’archive prospective et zéro effet de production.
