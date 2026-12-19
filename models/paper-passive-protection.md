# P0.6b — Ancre de protection après exécution passive

Statut : normatif (2026-12-19). Variante locale du [mode miroir MARKET](paper-market-execution.md), sans changement de l’agent ni du backtest par défaut.

## Constat

Dans les deux périmètres [P0.6a](../docs/analysis/paper-market-execution-2026-12-19.md), 73 extrêmes et 10 stops diffèrent immédiatement sur 162 paires protégées ; 4 stops restent différents après actualisation. La [politique](paper-signal-policy.md) autorise la clôture de règlement, pas les mèches antérieures à l’entrée. Le [registre](../apps/agent/src/passive-store.ts) utilise cette clôture ; le [rejeu](../packages/backtest/src/replay.ts) initialise la protection avec un prix synthétique égal au fill.

## Résolution pure

`resolvePassiveProtectionAnchor({ mode, decisionClose, intervalMs, executedAt, fillPrice, settlementCandle }) → { kind: 'ANCHOR', candle } | { kind: 'INVALID', code: 'INVALID_PASSIVE_ANCHOR' }`.

Sur une limite déjà exécutée, après décision de l’acteur passif et application du broker, préparer uniquement l’entrée du [calcul existant](paper-position-protection.ts). `FILL_PRICE` conserve la bougie synthétique historique. `SETTLEMENT_CLOSE` emploie la clôture de la bougie de règlement validée, jamais un prix de remplissage alternatif. Erreur fermée avant publication si incohérence. Pas de nouvelle machine, d’effet externe ou de transition durable.

## Invariants

1. **A1 — Isolation.** `SETTLEMENT_CLOSE` réservé au diagnostic `PAPER_WAKE`, A0 5 min, NEXT_PRIMARY_CLOSE, mono et consolidé. Pas de changement de la référence MARKET, des limites de risque, des frais, du calcul de l’ATR, de la politique de signaux ou de la fenêtre UTC. Les deux témoins P0.6a doivent rester reproductibles.
2. **A2 — Causalité.** Bougie primaire admise de début T, durée D = 300 000 ms, fill à T+D exactement. Temps entiers sûrs, prix finis positifs et OHLC cohérent. Ancre d’entrée `enteredAt = T+D`, prix moyen du broker frais inclus. À l’initialisation, utiliser l’ATR figé à la décision T, pas l’ATR calculé après règlement. Aucune mèche de cette bougie ne peut créer un extrême ou déclencher rétroactivement un stop pour la nouvelle position.
3. **A3 — Priorités.** Le stop antérieur garde la priorité avant tout fill. Annulation, expiration ou attente : aucune nouvelle ancre. Solde à plat : supprimer la protection. Réduction partielle : préserver l’identité et la protection antérieures. Nouvelle position : initialiser, puis actualiser avec les indicateurs courants au pas normal sans desserrer le stop ni recalculer le take profit déjà fixé. Ne pas réordonner les décisions pour réduire les compteurs.
4. **A4 — Preuves.** Comparer la protection immédiatement puis après actualisation, y compris si un seul côté est nul. Traces indépendantes, mode enregistré et contrôlé dans les manifestes ; rapport distinct, aucune réécriture des preuves précédentes. Les écarts `SIGNAL` et `BOOK` restent visibles. PP6 exige toujours la parité complète et la reprise.

## Vérification requise

- **V1 / A1–A2** : mode inconnu, configuration incompatible, mauvaise bougie, mauvaise date, OHLC invalide, mutation future, clôture inchangée avec mèches extrêmes ; préserver les témoins P0.6a.
- **V2 / A2–A3** : long et short, frais maker, ATR de décision distinct de l’ATR suivant, exemple XRP du 29 novembre à 13:25 UTC, stop monotone, absence de sortie rétroactive, réduction partielle puis totale, double contact et non-contact.
- **V3 / A4** : 19 196 clés par périmètre, comparaison aux deux étapes, première divergence et compteurs, admissions et PnL, garde consolidée, répétition et reprise après interruption, aucune correction des autres écarts.
