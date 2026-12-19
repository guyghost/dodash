# P1.5a — Protéger le seuil de rentabilité net à la clôture

Statut : normatif (2026-12-19). Proposition exploratoire A0 cinq minutes, hors ligne, désactivée par défaut.

## Constat

Sur les 70 pertes A0, [25 positions](../docs/analysis/p7-limits-and-exits-2026-12-19.md) avaient présenté au moins une clôture intermédiaire positive après frais de sortie simulés. Ce constat rétrospectif ne dit pas quand sortir. Le [précédent essai](agent-runtime.md) associant seuil à 22 pb et suivi à 35 pb avait écourté des gagnants. Ne pas le réintroduire. Le [suivi existant](paper-position-protection.ts) démarre par défaut à 60 pb en cinq minutes. Tester un seul palier, à la clôture et non sur un sommet intrabougie.

## Résolution pure

`resolvePaperBreakEven({mode, protection, close, closeAt, intervalMs, feeBps, slippageBps, pending}) → KEEP | TIGHTEN(stopLossPrice) | INVALID_BREAK_EVEN`. `OFF` par défaut. `NET_AT_CLOSE` uniquement dans les deux adaptateurs de diagnostic. Aucun nouvel ordre, état durable ou appel externe.

- `POSITION_MARKED` : pour une position A0 encore ouverte après traitement de la clôture, sans sortie en attente, sur une bougie 5 min entièrement postérieure à l’entrée, utiliser `A = averagePrice` du broker (frais d’entrée déjà inclus), `s = slippageBps / 10 000`, `f = feeBps / 10 000`. Valeurs finies, prix et base positifs, `0 ≤ f,s < 1`, identité et chronologie valides. Incohérence en mode actif : comparaison invalide, jamais de correction silencieuse.
- `THRESHOLD_REACHED` : variation favorable de clôture depuis A ≥ 45 pb (seuil A0 `earlyExitBpsMultiMinute`, figé sans recherche) : LONG `close ≥ A × 1,0045`, SHORT `close ≤ A × 0,9955`. Sinon `KEEP`. Prix théorique d’équilibre MARKET : LONG `B = A / ((1 − s) × (1 − f))` ; SHORT `B = A / ((1 + s) × (1 + f))`. Si le cours ne dépasse pas strictement B du côté favorable, `KEEP`.
- `PROTECTION_CARRIED` : uniquement pour la prochaine bougie, LONG relever le stop à B s’il est plus bas, SHORT le descendre à B s’il est plus haut. Conserver toute protection plus stricte et tous les autres champs. Ne jamais appliquer le nouveau stop à la mèche qui a précédé son calcul. `PRIOR_STOP_REQUIRED` et les sorties existantes restent prioritaires. Aucune réécriture d’une LIMIT déjà admise. `POSITION_CLOSED` efface la protection comme aujourd’hui ; pas de transfert à la prochaine position.

## Invariants

1. A0 complet contre un seul candidat, même archive du 15 décembre, quatre actifs synchronisés, mêmes entrées, tailles, coûts et règles hors ce palier. Aucun accès à P1.1b et aucune activation. Aucun changement de P7, du backtest par défaut, de `failed`, `halted` ou `RESET`.
2. La protection ne garantit pas un gain nul : le MARKET s’exécute selon le miroir existant, pas au prix théorique B. Un gap ou une clôture défavorable peut encore produire une perte. Interdire tout remplissage fictif à B.
3. Publier les deux résultats, premier resserrement et première décision modifiée, nombre de protections modifiées, pertes et gains par direction, clôtures, PnL net, PF, frais, exposition et recul maximal. Comparer les gagnants aussi, sans supposer les trajectoires identiques après bifurcation.

## Vérification requise

- V1 : `OFF`, LONG/SHORT, deux côtés du seuil et égalité, prix B inversé par le broker à frais et glissement nuls puis A0, frais d’entrée comptés une fois, paramètres invalides.
- V2 : exclusion de la bougie d’entrée, mèche antérieure, sortie en attente, gap, stop déjà plus strict, annulation prioritaire, clôture puis réouverture, aucune régression de l’ancre passive.
- V3 : témoin A0 identique, agent et miroir indépendants `MATCH` sur 19 196 clés par bras, répétition des deux moteurs, aucune activation ni donnée prospective.
