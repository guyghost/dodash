# P2.1e — Répétition de 24 heures, 22 décembre 2026

**Six opérations synthétiques clôturées, deux comparables.** Sur SOL, les deux sorties anticipées auraient réduit la perte. Sur XRP, elles l’auraient aggravée. Les prix de franchissement sont construits : cet essai valide le calcul, pas la rentabilité d’une fréquence. Aucun appel de marché, ordre réel, déploiement ou lancement différé.

[Protocole](../../models/paper-stop-day.md) · [Revue](../../models/paper-stop-day.review.md) · [Rapport JSON](evidence-paper-stop-day-2026-12-22.json)

## Résultat net, en USD

| Opération comparable | C | Écart FAST_5 − C | Écart FAST_15 − C |
|---|---:|---:|---:|
| SOL LONG, 01:00 UTC | −14,94 | +9,97 | +9,63 |
| XRP LONG, 19:00 UTC | −3,09 | −3,31 | −3,61 |
| Total sur ces deux paires | −18,02 | +6,66 | +6,02 |

Totaux calculés avant arrondi. Sur ces deux paires, les nets simulés sont −11,37 et −12,00 USD. Frais alternatifs : 6 pb de la valeur au VWAP intégral, soit 0,952 et 0,951 USD de sortie au total. Le scénario de franchissement durable impose 1 puis 5 pb de glissement ; il explique l’écart de 0,63 USD entre fréquences. Ce n’est pas une estimation du glissement sur Hyperliquid.

Sur les **six** opérations de C, capital initial 40 000 USD, solde final 39 958,79 USD, net −41,21 USD dont 3,22 USD de commissions. Aucun reliquat ni ordre en attente. Aucun total alternatif sur six opérations : les quatre autres ne sont pas valorisées à zéro.

- ETH et XRP à 01:15 : couverture incomplète sur au moins une fréquence. À chaque renouvellement, le créneau à +60 s précède la publication de 1 ms, mais l’envoi simulé à +5 ms la dépasserait. Soit 18 créneaux non envoyés par position.
- SOL à 18:45 : première observation rapide volontairement manquante, même si les deux fréquences ont ensuite un prix.
- ETH à 19:00 : profondeur insuffisante pour sortir intégralement.

## Contrôles

- **V1 — calendrier.** Première journée UTC libre : 31 janvier 2027, échauffement le 30 à 07:20, dernière clôture le 1er février à 00:00 et dernier calcul à 00:01. Aucun carnet à compter de minuit. Bornes historiques inchangées. Tests de parité XState, refus d’armement, retard, STOP et perte en vol. Plafond théorique : 1 152 demandes de bougies et 69 120 de carnets, soit 70 272, non validé pour un réseau réel.
- **V2 — exécution.** Node 22.23.3, Tau sur fenêtres de 200 bougies, décisions C séquentielles. 288 lots, 3 100 lignes avec raccords, 1 152 décisions. Les 1 414 demandes de carnet simulées incluent les 688 partagées avec FAST_15. Les 37 créneaux manquants correspondent aux 36 non envoyés et à une réponse absente. La répétition accélérée ne mesure pas la disponibilité pendant 24 heures réelles.
- **Reprise.** Fermeture du journal et des calculateurs au pas 11 avec LIMIT SOL en attente. Les 13 premiers pas sont identiques au témoin sans interruption. Contrôle séparé des 577 empreintes, échéances et compteurs depuis SQLite. Tête `47ef2bb1a24ed8e857dfe5218704be3b24e3de58d53cab3e7a43d8629edc89a3`. Le premier affichage du bilan a échoué après les 288 validations : il traitait les valeurs par actif comme un scalaire. Après correction, relecture sans modifier le fichier et reprise indépendante depuis une copie du préfixe 287 avec recalcul du dernier pas : JSON identiques octet pour octet. Historique altéré refusé, même avec une chaîne reconstruite. La chaîne n’est pas une signature externe.
- **V3 — comptabilité.** Vérification séparée des flux de trésorerie par actif à chaque pas, des 12 règlements, des frais, du glissement et des deux écarts nets. Tests complémentaires SHORT, clôture immédiate, contact tardif, trou, profondeur, position résiduelle et absence de paire. Les observateurs ne changent ni les décisions de C ni les entrées suivantes.

## Reproduction hors ligne

Depuis la racine, dépendances installées, Node 22.23.3 :

```sh
pnpm --filter @dodash/models build
cli=apps/agent/scripts/paper-stop-day.mjs
d=$(mktemp -d)
node "$cli" prepare > "$d/plan.json" || test "$?" = 2
node "$cli" simulate "$d/day.sqlite" > "$d/result.json"
node "$cli" report "$d/day.sqlite" > "$d/read.json"
cmp "$d/result.json" "$d/read.json"
cmp "$d/read.json" docs/analysis/evidence-paper-stop-day-2026-12-22.json
```

`prepare` reste bloqué. `simulate` exige un fichier neuf. `resume` accepte uniquement un journal en attente entre deux lots ; une réservation interrompue passe à `LOST`, sans répétition. `report` exige la fin. SHA-256 du rapport : `e057fd2870a818d2284d9dc97550a79e70265471a2cc6bb5804fbf351ad83894`.

**Aucune collecte programmée.** Avant un essai réel : manifeste de la cible, parité numérique, veille indépendante, STOP durable, budget IP partagé et accord explicite. Il faudra notamment réserver durablement chaque tentative réseau et revoir la gestion des créneaux à la frontière de publication avant toute activation. La semaine de mars reste distincte.
