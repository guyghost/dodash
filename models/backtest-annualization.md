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

## Amendement 2026-12-15 — Adoption normative et comparabilité des conventions

Statut : normatif (2026-12-15).

La convention et les codes d’indisponibilité proposés le 13 décembre 2026 sont
adoptés sans modifier `calculateMetrics` (`metrics.sharpe` reste `LEGACY_252`)
ni `evaluateV2` (le lecteur v2 continue de recevoir exclusivement des champs
finis).

### Compléments au contrat pur (`models/backtest-annualization.ts`)

```ts
export type SharpeConvention =
  | { readonly kind: "LEGACY_252" }
  | { readonly kind: "CALENDAR_365"; readonly intervalMs: number };

export type SharpeErrorCode =
  | "INVALID_INTERVAL"
  | "INVALID_EQUITY_SERIES"
  | "INSUFFICIENT_RETURNS"
  | "ZERO_VARIANCE";

export type SharpeProjection =
  | {
      readonly ok: true;
      readonly convention: SharpeConvention;
      readonly sharpe: number;
      readonly periodsPerYear: number;
      readonly observations: number;
    }
  | {
      readonly ok: false;
      readonly convention: SharpeConvention;
      readonly code: SharpeErrorCode;
    };

export const CALENDAR_365_MS = 365 * 86_400_000;

export declare function sharpeConventionsEqual(
  left: SharpeConvention,
  right: SharpeConvention,
): boolean;

export declare function compareSharpeProjections(
  left: SharpeProjection,
  right: SharpeProjection,
): { readonly ok: true; readonly delta: number } | { readonly ok: false; readonly code: "INCOMPATIBLE_CONVENTIONS" | "SHARPE_UNAVAILABLE" };
```

### Précisions de validation (INV-SA2 à INV-SA5)

1. `CALENDAR_365` exige `Number.isSafeInteger(intervalMs)` et `intervalMs > 0` ;
   sinon `INVALID_INTERVAL` (`periodsPerYear = CALENDAR_365_MS / intervalMs`).
2. Avant `INSUFFICIENT_RETURNS`, chaque point de la courbe est validé : `at` est
   un entier sûr `>= 0`, `equity` est fini et `> 0`, les horodatages sont
   strictement croissants (`LEGACY_252`) ou espacés exactement de `intervalMs`
   (`CALENDAR_365`). Tout écart renvoie `INVALID_EQUITY_SERIES`.
3. `curve.length < 3` (moins de deux rendements) renvoie `INSUFFICIENT_RETURNS`.
4. Un rendement non fini renvoie `INVALID_EQUITY_SERIES` ; une variance
   échantillon `<= 0` ou un ratio non fini renvoie `ZERO_VARIANCE`.
5. `compareSharpeProjections` refuse (`INCOMPATIBLE_CONVENTIONS`) toute
   comparaison entre deux projections dont `sharpeConventionsEqual` est faux,
   et refuse (`SHARPE_UNAVAILABLE`) si l’une des projections est en échec.
