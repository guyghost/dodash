# P2.0u — Comparaison appariée des protections, répétition bornée

Statut : normatif (2026-12-21). Étape locale avant toute observation prospective.

## Constat

Le [raccordement](paper-stop-bridge.md) n’accepte que la grille locale de janvier. Sur [21 clôtures](../docs/analysis/paper-stop-bridge-2026-12-21.md), aucune ne possède de carnet contemporain ni d’heure de publication. Ne pas déplacer les dates des carnets de décembre. Tester ensemble journal, publication, profondeur, cadences et bilan sans produire de résultat de marché.

## Résolution pure et effets

`resolvePaperStopComparison(closed: readonly PaperStopBridgeSummary[])` → bilan ou refus à code fermé `INVALID_SUMMARY`, `DUPLICATE`, `NUMERIC_RANGE`. Projection pure, pas de nouvelle machine : conserver les acteurs XState P2.0t par produit. Vérifier identités, unicité par produit et entrée/sortie, prix, quantités, frais, sens, chronologie, compteurs et cohérence du net et des écarts (tolérance absolue 10⁻⁸ USD). Conserver les positions ouvertes hors agrégats.

- Pour chaque sortie et cadence, classer dans cet ordre : `INCOMPLETE` si publication absente ou couverture incomplète ou trou, `NO_CONTACT` si aucun contact, `INSUFFICIENT_DEPTH` sans VWAP intégral, sinon `PRICED`. Une observation après trou reste diagnostique. Aucune imputation de zéro.
- Compter les quatre catégories par cadence et les couples. Comparaison financière uniquement des paires `PRICED` des deux côtés. Sur ce même ensemble : net C, écarts cumulés FAST_5 et FAST_15 contre C selon P2.0t, différence 5 moins 15, nombres meilleurs/pires/égaux. Sans paire, montants comparatifs `null`. Distinguer le net C de toutes les clôtures. Ne pas extrapoler aux exclus.
- Commande locale explicite de répétition sur un fichier SQLite existant, lecture seule, mêmes contrôles que P2.0t. Réutiliser le lecteur de préfixe vérifié et la projection de publications ; ne pas changer la sortie de la commande historique. Deux lectures logiques : témoin sans heures ni carnets et injection synthétique sur les mêmes décisions. Pas d’horloge murale, réseau, clé, ordre, mutation du pilote, déploiement ou collecte. `PUBLISH` simulé à clôture + 60 001 ms ; `BOOK` ou `MISS` sur les créneaux demandés, une seule trame par produit/créneau ; révision suivante et `HALT` final selon P2.0t. Échec d’acteur ou divergence du registre → refus, jamais de bilan partiel présenté comme complet.
- Plan de test déterministe par rang d’ouverture par produit, cyclique, fixé avant lecture des sorties : franchissement durable à prix décroissant pour LONG (inverse SHORT), rebond après contact rapide seul, aucun contact, trou puis contact, profondeur insuffisante au premier contact, contact commun au premier créneau partagé, contact différé après une révision. Prix relatifs au stop courant, pas au futur règlement. Ne jamais forcer une position à rester ouverte pour le test. Rapport JSON `SYNTHETIC_ONLY` : scénario, compteurs de lectures, détails et bilan, témoin et rapprochement. Les chiffres injectés n’ont aucune valeur prédictive.

## Invariants

1. Le témoin ne reçoit jamais d’heure inventée. Toute injection reste séparée du journal, des archives réservées et des sorties P2.0t.
2. Un seul échantillon partagé, premier contact inchangé, aucun accès à plat ou après la fin, au plus 2 016 × 4 × 60 créneaux ; aucun réessai. Aucun bénéfice financier attribué à une absence de données.
3. Le calendrier, les six verrous du pilote et la stratégie restent inchangés. Une campagne publique de sept jours nécessite une source C contemporaine isolée, une période indépendante, un budget, un arrêt et une autorisation distincte.

## Vérification requise

- V1 : classifications, asymétrie, paire vide, LONG/SHORT, signes, frais, agrégats appariés, refus de doublons et dérives numériques.
- V2 : scénarios causaux, grille partagée, changement de stop, clôture sans contact, arrêt, journal absent ou invalide, non-régression de la commande P2.0t.
- V3 : répétition locale sur sept jours simulés, empreinte SQLite inchangée, registres identiques, double reproduction, recalcul indépendant des dénominateurs et écarts, rapport daté et limites.
