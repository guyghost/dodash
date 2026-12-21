# P2.0r — Observer les stops toutes les 5 ou 15 secondes ?

**Le banc distingue un contact bref d'un mouvement durable, mais ne permet pas de choisir la meilleure cadence économique.** Les 14 observations sont des tests artificiels, pas des données de marché. Ni collecte, ni écriture de position, ni instruction d'ordre. Aucune extension des campagnes prospectives.

## Ce que voit chaque cadence

Une fenêtre de cinq minutes par cas, quantité 2, seuil 100, actif fictif indexé par SOL-USD. Un carnet toutes les cinq secondes, la grille de quinze secondes retient exactement un créneau sur trois. Les temps partent du début de la fenêtre. Prix moyens pondérés sur la quantité intégrale ; écart net contre la sortie simulée de C, positif si l'observation est plus avantageuse.

| Cas | Grille 5 s | Grille 15 s | Interprétation |
|---|---|---|---|
| LONG, excursion puis rebond | +10 s, 99,85 ; −2,26 USD | Aucun contact | La clôture à 101 est plus favorable que la vente immédiate. Pas de valeur imputée à la grille lente. |
| SHORT, mouvement durable | +20 s, 100,05 ; +3,94 USD | +30 s, 100,45 ; +3,14 USD | Un achat plus tôt aurait ici coûté 0,80 USD de moins, frais compris. |
| Sans contact | 60 observations | 20 observations | Couverture complète sur chaque grille, pas entre deux créneaux. |
| Lecture manquante | Incomplet | Incomplet | Un trou à +15 s interdit de conclure à une absence de contact sur la grille. |
| Profondeur insuffisante | +15 s, non chiffrable | +15 s, non chiffrable | Une unité affichée pour deux demandées. Aucun remplacement par un meilleur carnet ultérieur. |
| Cotation seule | +15 s, 99,95 | +15 s, 99,95 | Sans sortie confirmée du témoin, l'écart reste `null`. |
| Trou avant contact | +30 s, 98,95 ; +1,94 USD | +30 s, 98,95 ; +1,94 USD | Couverture incomplète : premier contact **observé**, pas nécessairement le premier du marché. |

Chaque carnet synthétique porte une date de marché à +20 ms de la demande et arrive à +80 ms. Les 60 ms d'âge et 80 ms d'aller-retour sont imposées par le test, pas mesurées sur un réseau. Aucune statistique de bénéfice moyen sur ces exemples choisis. Le gain de [P2.0q](paper-stop-overshoot-2026-12-20.md) reste hypothétique.

## Fonctionnement et limites

- À plat, aucune lecture. Pour une position donnée, ne commencer qu'au premier créneau admissible après publication ou à la publication exacte. Arrêter les lectures au premier contact, y compris en cas de profondeur insuffisante. En cas de révision ou de fermeture anticipée, l'appelant doit interrompre la fenêtre avec `HALT`.
- LONG : premier bid au seuil ou en dessous, consommation des bids. SHORT : premier ask au seuil ou au-dessus, consommation des asks. Le [calcul de profondeur](../../models/p7-prospective-pricing.ts) ne suppose pas de liquidité au-delà du carnet. Un contact sur une cotation ne prouve ni une transaction ni une exécution possible après latence.
- Le témoin n'est chiffré qu'en présence d'une sortie stop confirmée. Prix de clôture ajusté de 2 pb défavorables contre prix moyen affiché, 6 pb de commission de chaque côté de la comparaison. Le prix moyen n'est pas pénalisé une deuxième fois pour la profondeur. L'âge du carnet et l'aller-retour sont chacun limités à 2 s ; les dépassements valides temporellement sont comptés comme trous. `complete` porte sur les créneaux attendus jusqu'au premier contact ou jusqu'à la clôture en l'absence de contact.
- Le [modèle pur](../../models/paper-stop-observer.ts) et la [machine XState](../../models/paper-stop-observer.machine.ts) reçoivent uniquement des événements. Aucun minuteur ni accès au pilote. Pour utiliser des cotations réelles, il faudra encore définir et valider séparément la provenance des protections, les identités et révisions, la synchronisation des horloges, les limites de lecture et la rétention des preuves.

## Vérification hors ligne

[Protocole](../../models/paper-stop-observer.md) · [Revue](../../models/paper-stop-observer.review.md) · [Résultats synthétiques](evidence-paper-stop-observer-2026-12-21.json)

- V1 : [tests du résolveur](../../models/paper-stop-observer.test.ts), prix, profondeur, temporalité, validation et frais.
- V2 : [tests de parité](../../models/paper-stop-observer.machine.test.ts), comparaison du contexte et de l'état après chaque événement, couverture, premier contact, erreurs et réinitialisation.
- V3 : [banc](paper-stop-observer.mjs) sans source externe, contrôles des lectures, écarts et cas non chiffrables. Depuis la racine, dépendances installées, Node 22.23.3 :

```sh
set -e
pnpm --filter @dodash/models build
pnpm --filter @dodash/models test paper-stop-observer
out=$(mktemp)
node docs/analysis/paper-stop-observer.mjs > "$out"
cmp "$out" docs/analysis/evidence-paper-stop-observer-2026-12-21.json
```
