# Annualisation du Sharpe par campagne

Proposition du 13 décembre 2026 à valider. Aucune activation.

## Constat

Le calcul de `metrics.sharpe` applique √252 à la série de rendements entre
deux valorisations successives, quelle que soit leur fréquence. Le
[protocole funding](funding-edge-campaign.md) fige cette échelle, y compris
pour le seuil A1 de 0,25. La [revue du portefeuille mixte](core-satellite-mix.review.md)
la conserve à titre indicatif. Les [études journalières](daily-edge-long-campaign.md)
emploient déjà √365.

La capture du 13 décembre contient 819 clôtures consécutives à cinq minutes.
À rendements identiques, le facteur calendaire √105120 multiplie le ratio
historique par 20,424. Cet écart est purement arithmétique. Moins de trois
jours d’observation ne suffisent pas à établir une performance annuelle.

## Contrat proposé

Pour une nouvelle campagne, figer la convention dans le manifeste avant le
premier rejeu. La conserver pour chaque scénario, segment et référence.
La lecture des anciens rapports reste inchangée.

```ts
type SharpeConvention =
  | { kind: "LEGACY_252" }
  | { kind: "CALENDAR_365"; intervalMs: number }

type SharpeProjection =
  | { ok: true; sharpe: number; periodsPerYear: number; observations: number }
  | { ok: false; code: "INVALID_INTERVAL" | "INVALID_EQUITY_SERIES"
      | "INSUFFICIENT_RETURNS" | "ZERO_VARIANCE" }

declare function projectSharpe(
  curve: readonly { at: number; equity: number }[],
  convention: SharpeConvention,
): SharpeProjection
```

1. **INV-SA1.** Sans option explicite, conserver le calcul actuel, y compris
   son résultat nul quand l’écart-type est nul. Un rapport antérieur sans
   métadonnées reste sans métadonnées.
2. **INV-SA2.** Pour `CALENDAR_365`, la durée est celle des valorisations
   primaires, issue du manifeste. Le nombre de périodes est
   `365 × 86 400 000 / intervalMs`. Les sous-bougies d’exécution et le nombre
   de transactions n’interviennent pas.
3. **INV-SA3.** Vérifier les horodatages entiers, ordonnés et espacés de la durée
   explicite, les valorisations finies et strictement positives, ainsi que
   les rendements finis. Refuser les intervalles non entiers ou non positifs,
   les séries incomplètes, les doublons et les trous. Ne pas interpoler.
4. **INV-SA4.** Calculer les rendements simples nets `E[i] / E[i-1] − 1` avec
   un taux sans risque nul. Multiplier la moyenne divisée par l’écart-type
   d’échantillon par la racine du nombre de périodes. Exiger au moins deux
   rendements et une variance strictement positive.
5. **INV-SA5.** Dans un nouveau rapport versionné, publier la convention,
   la durée, le nombre de rendements et la valeur ou le code d’indisponibilité.
   Refuser les comparaisons entre conventions différentes. Ne réutiliser aucun
   seuil historique sans nouveau protocole. Cette projection pure ne déclenche
   aucune transition d’ordre et ne requiert aucun accès réseau.

## Vérification requise

- INV-SA1 et INV-SA5. Reproduire les valeurs figées et les rapports v2 sans altération,
  refuser une comparaison de conventions différentes.
- INV-SA2 et INV-SA4. Vérifier 365, 8 760 et 105 120 périodes pour des clôtures
  journalières, horaires et toutes les cinq minutes. Une granularité d’exécution plus fine
  ne change pas le facteur de la courbe primaire.
- INV-SA3 et INV-SA4. Couvrir un intervalle invalide, une clôture manquante ou dupliquée,
  une équité invalide, un rendement unique et une série constante.
