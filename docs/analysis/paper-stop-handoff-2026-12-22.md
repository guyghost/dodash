# P2.1f — Synchronisation des protections, 22 décembre 2026

**34 lectures récupérées, 2 départs annulés, 1 réponse toujours manquante.** Les 288 cycles synthétiques de [P2.1e](paper-stop-day-2026-12-22.md) ont été relus sans recalcul des décisions ni appel de marché. Le nouveau parcours est réservé au rejeu hors ligne. [Protocole](../../models/paper-stop-handoff.md) · [Revue](../../models/paper-stop-handoff.review.md) · [Détail des 36 créneaux et du bilan](evidence-paper-stop-handoff-2026-12-22.json).

| Mesure physique | Témoin | Rejeu |
|---|---:|---:|
| Demandes simulées | 1 414 | 1 448 |
| Dont partagées avec FAST_15 | 688 | 722 |
| Créneaux manquants | 37 | 1 |
| Opérations clôturées / comparables | 6 / 2 | 6 / 2 |

## Pourquoi ce changement ?

Sur deux positions ETH et XRP, la protection est publiée 1 ms après l’échéance théorique. Le départ simulé arrive à +5 ms. Pour chacune des 17 reconductions par position, la nouvelle révision est donc connue **avant** l’envoi. Un seul carnet est construit à +10 ms et reçu à +75 ms. Lors des deux révocations, la position n’existe plus au départ : la demande n’est ni envoyée ni comptée comme manquante. Une lecture déjà envoyée ne peut jamais être réaffectée. Les 34 lectures additionnelles consomment bien le budget simulé.

ETH à 01:15 UTC présente un contact rapide, mais aucun contact lent en 359 observations. Sur XRP à 01:15, aucun contact sur 1 079 observations rapides et 359 lentes. Ces absences remplacent des diagnostics incomplets, pas des sorties au prix de C. Le trou volontaire SOL demeure et le carnet ETH trop peu profond reste exclu.

Le net des six opérations C reste −41,21 USD. Sur les deux seules paires exploitables, les écarts restent +6,66 USD et +6,02 USD. Les scénarios sont construits : ni la rentabilité d’une fréquence ni une latence de réseau réelle ne sont établies.

## Vérification et reproduction

- V1 — `paper-stop-handoff.test.ts` et `paper-stop-handoff-continuity.test.ts` : égalité, LONG/SHORT, réponse en vol, révocation, nouvelle position, erreur de révision, horloge, HALT, minuit et ancien parcours.
- V2 — `paper-stop-day-metrics.test.ts` et `paper-stop-day-observer.test.mjs` : comptage, arrêt après contact, trou, prix sans profondeur, publication et règlement distincts, absence de paire.
- V3 — `paper-stop-handoff.test.mjs` : refus des commandes étrangères et journaux incomplets. Rejeu complet sur le journal original et celui repris au pas 287 : rapports identiques. Contrôle séparé via Python et SQLite en lecture seule : les 36 identités produit/créneau, horaires, stops et révocations concordent avec les décisions C. SHA-256 du fichier SQLite original avant et après : `2ac893557b7b4bdda8cd771042cb2d0764f6d71bb7f6569ef94418f33dc59760`. L’identité logique est la tête du journal, pas l’organisation physique des pages.

Avec Node 22.23.3 et le journal `day.sqlite` créé par la [procédure P2.1e](paper-stop-day-2026-12-22.md#reproduction-hors-ligne), depuis la racine :

```sh
pnpm --filter @dodash/models build
node apps/agent/scripts/paper-stop-handoff.mjs "$d/day.sqlite" > "$d/handoff.json"
cmp "$d/handoff.json" docs/analysis/evidence-paper-stop-handoff-2026-12-22.json
```

SHA-256 du rapport : `8cc6a387691a455e24cf415a8c60569e27ff7057490d762820c2a52650d642be`. Le témoin P2.1e est vérifié avant tout rejeu. Aucun changement de cible Cloudflare, ni programmation de collecte. Un lancement autonome doit encore traiter les heures de départ variables, la réservation durable des tentatives, les limites réseau et l’arrêt supervisé.
