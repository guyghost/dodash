# P2.1f — Synchronisation de la lecture avec la protection publiée

Statut : normatif (2026-12-22). Comparaison locale versionnée, sans collecte.

## Constat

[La journée P2.1e](../docs/analysis/paper-stop-day-2026-12-22.md) contient 37 créneaux physiques manquants. Sur deux positions de 18 intervalles, l’échéance UTC +60 000 ms précède la publication de 1 ms et le départ fictif de 5 ms. Parmi les 36 départs empêchés, 34 coïncident avec le maintien de la position et deux avec sa révocation. Le dernier trou est une réponse manquante injectée. Un changement de convention ne doit ni réécrire le journal ni inventer un prix.

## Résolution pure

`resolvePaperStopHandoff(input) → BEFORE | RENEW | CANCEL | MISS | CLOSED | INVALID_TIME` : projection d’un créneau déjà dû ou à venir, sans I/O. `resolveHandoffStopContinuity(state,event)` et `resolvePaperStopHandoffMetrics(trades)` spécialisent les réducteurs existants pour le seul rejeu P2.1f. Même grille et mêmes plafonds que [P2.1e](paper-stop-day.md). Pas de nouvelle machine de campagne : le journal XState de la journée reste terminal et en lecture seule. Pas de changement des chemins historiques.

- Identité physique : produit et créneau UTC, commun aux deux cadences. Dans cette fixture uniquement, arbitrage de départ programmé à `slotAt + 5 ms`. Conserver créneau nominal, envoi, date du carnet, réception et publication distincts. Aucune avance de publication. À égalité, traiter `PUBLISH` avant le départ. Ce décalage n’est ni une tolérance réseau ni un délai de rattrapage.
- `BEFORE` : si départ antérieur à la nouvelle publication, seule l’ancienne révision est admissible. Une réponse reçue à la publication ou après est écartée, `MISS` facturé sans seconde demande. Absence, prix périmé, retard ou trame invalide conservent les garde-fous existants. `CLOSED` à minuit exclusif, aucun rattrapage.
- Si le créneau est déjà échu mais pas encore envoyé à la publication, traiter la publication avant de construire la trame. `RENEW` : même position, stop monotone ; conserver le créneau non envoyé sur la ou les cadences dues, lire une seule fois après publication avec la nouvelle révision. Exiger envoi et carnet au plus tôt à publication, réception strictement avant la borne suivante ; ne jamais déplacer une lecture en vol. `CANCEL` : révocation avant départ, comptée à part, ni lecture ni trou. Une nouvelle position démarre au premier multiple UTC à partir de sa publication, jamais sur un ancien créneau. Aucun contact écrasé. Les autres créneaux antérieurs non servis restent des trous.
- `BOOK`, `MISS`, `PUBLISH`, `HALT`, `RESET` : mêmes gardes et états que [P2.0w](paper-stop-continuity.md), sauf arbitrage ci-dessus. `failed` et `halted` stables jusqu’à `RESET`. Erreurs fermées ; refuser le bilan si chronologie, intégrité, compteurs ou identité incohérents.
- Métriques dédiées : première échéance inchangée, fin exclusive au départ planifié avant révocation ou minuit, révision du contact selon départ, horodatage du carnet non antérieur à la protection. Réception strictement avant le règlement de C pour une comparaison. Même règle de paires, VWAP, commissions et exclusions. Ne pas traiter une absence de contact comme un écart nul.

## Invariants

1. Aucun changement de livre, ordre, prix d’exécution, stratégie C, journal ou preuve P2.1e. Relire le préfixe complet vérifié et reproduire le témoin avant comparaison. Aucun appel de marché, secret, accès aux fenêtres réservées, déploiement, service ou armement.
2. Un départ au plus par produit et créneau, FAST_15 partagé, budgets vérifiés. Distinguer annulations, transferts, demandes, trous et contacts. Aucun faux trou supprimé par simple reclassement rétrospectif ; une lecture transférée exige un nouveau carnet synthétique après publication, jamais une ancienne réponse réétiquetée.
3. L’essai évalue la synchronisation à départ déterministe. Aucun jugement de rentabilité, preuve de latence réelle ni autorisation de collecte autonome.

## Vérification requise

- V1 — avant, égalité, après, réponse en vol, révocation, nouvelle position, renouvellement LONG/SHORT, premier contact conservé, temps et identités invalides, minuit et non-régression historique.
- V2 — comptage des deux cadences, trou volontaire, profondeur insuffisante, premier contact au créneau transféré, publication et règlement distincts, bilan sans paire.
- V3 — rejeu hors ligne des 288 lots en lecture seule, empreintes avant/après, reproduction du témoin, contrôle indépendant des 36 créneaux et du bilan C, rapport français et régressions.
