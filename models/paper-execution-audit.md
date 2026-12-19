# P0 — Parité d’exécution et résultats par déploiement paper

Statut : normatif (2026-12-19). Périmètre : diagnostic local en lecture seule, sans activation dans l’agent.

## Constat

Le 19 décembre, `/pnl?limit=50` de `btc-usd--multi` contient 25 confirmations dont 18 au tarif de 1 pb, toutes terminées avant la clôture primaire suivante. Le tarif seul ne prouve pas le type d’ordre. Aucun identifiant de déploiement n’est exposé sur ces lignes. `BUILD_SHA` au démarrage ou à la sonde ne date pas les anciens cycles. Le [contrat des limites](paper-passive-order.md) est optionnel dans `packages/backtest/src/replay.ts`, absent de `apps/agent/src/paper-order-store.ts`. Ce dernier appelle directement `executePaperOrder` qui valorise la limite sans attendre la bougie suivante.

Depuis 00:00 UTC, quatre clôtures réalisent +22,276166 USD contre +22,826098 USD de variation journalière affichée à 10:18 UTC. Une position SOL traverse minuit. Ces deux mesures n’ont pas la même base ; ne pas imputer l’écart à des frais manquants sans les valorisations de frontière.

## Résolution pure

```ts
declare function comparePaperExecution(input: ExecutionEvidence): ExecutionCheck
declare function summarizePaperDeployments(input: AuditEvidence): DeploymentReport
```

La coquille locale lit des exports hors ligne : cycles et confirmations du journal paper, intentions, bougies primaires, valorisations par produit, preuves de version du Worker agent. Elle valide les formats, normalise les heures en ms UTC, appelle le cœur et écrit le rapport local. Aucune mutation SQLite, commande réseau, modification de configuration ou décision de trading. Réutiliser les exports de `models/index.ts` et le vérificateur historique comme fixture, sans réécrire les archives.

### P0.1 — Comparaison à intention identique

1. `EVIDENCE_LOADED` → `checking`. Identifier agent, session, produit, cycle, ordre et convention. Exiger le type explicite ; `MARKET` → `OUT_OF_SCOPE`, type inconnu → `INCOMPLETE`. Ni tarif ni sens ne prouvent une limite.
2. `LIMIT_OBSERVED` → soumettre les faits figés T, D, quantité, sens, prix et stop antérieur documenté (ou absence prouvée) à `resolvePassiveOrder`. N’utiliser que la bougie primaire du produit débutant à T et clôturée à la date de coupe. Respecter PP1–PP5, sans substituer une bougie ultérieure. `WAIT` → `PENDING`, `FAIL` → `INCOMPLETE` avec le code du résolveur. Une confirmation prouvée avant T+D est toujours signalée séparément (`EARLY_CONFIRMATION`), même si le contact est inconnu.
3. `OUTCOME_COMPARED` → comparer l’issue terminale observée à `FILL`, `EXPIRE` ou `CANCEL` ; sur fill comparer identifiant, quantité, prix, frais maker et heure effective (pas l’heure de fin du cycle). `MATCH`, `MISMATCH` ou `INCOMPLETE` si preuve insuffisante. Signaler la première divergence par produit ; les contrôles suivants sont conditionnels aux intentions réellement observées, pas une nouvelle trajectoire. `REPORT_READY` → `done`.

### P0.2 — Attribution et statistiques

1. `CYCLE_OBSERVED` → rattacher chaque confirmation à la version Cloudflare du Worker agent prouvée pour ce cycle (jointure agent/session/produit/cycle, jamais le Worker dashboard). SHA facultatif. Preuve absente → `UNKNOWN_VERSION`, preuves contradictoires → `VERSION_CONFLICT`. Isoler ces lignes et publier la couverture en nombre et montant. Ne jamais propager la dernière version connue.
2. `FILL_OBSERVED` → dédupliquer par agent/session/produit/ordre et identifiant de fill si disponible. Une relivraison identique est neutre ; un conflit invalide le segment (`CONFLICTING_FILL`). Séparer version, configuration, convention et produit avant consolidation. En cas de retour à une version antérieure, conserver des segments chronologiques distincts.
3. `POSITION_CLOSED` → compter une réduction réalisée par confirmation, y compris partielle ou inversion. Utiliser le `realizedPnl` persisté du broker (frais d’entrée dans le prix moyen, frais de sortie déjà déduits) ; `null` n’est pas zéro. Attribuer à la version de sortie et isoler les positions héritées ou d’origine inconnue dans un sous-total, hors échantillon homogène. Suivre les renforts jusqu’au retour à plat ; l’inversion démarre une nouvelle position pour le reliquat.
4. `SEGMENT_CLOSED` → publier confirmations, frais de tous les fills, réductions gagnantes/perdantes/neutres, taux de gain, somme et moyenne nettes, profit factor = somme positive / valeur absolue de la somme négative. Dénominateur nul → `null` et `NO_LOSSES` ou `NO_CLOSES`. Calculer séparément la variation d’équité entre bornes synchronisées, hors flux externes ; réconcilier avec réalisé + variation du latent + autres flux internes documentés. Bornes absentes, reset, historique tronqué ou trou → `PARTIAL`, sans extrapolation ; écart supérieur à 0,01 USD → `UNRECONCILED`. `REPORT_READY` → `done`.

Une entrée structurellement illisible conduit à `failed` (`INVALID_EXPORT`), stable jusqu’à `RESET` local. Ces projections finies ne pilotent pas de machine de trading. L’acteur XState des ordres passifs et la machine mère restent inchangés.

## Invariants

1. **EA1**. Une preuve manquante ne constitue ni une exécution ni un succès de parité. Un tarif maker reste un indice.
2. **EA2**. Aucune correction du PnL par suppression de lignes. La parité complète exige le rejeu séquentiel PP6, y compris MARKET, risque, protections et réservations multi-produits.
3. **EA3**. Chaque fill contribue au plus une fois ; les groupes inconnus restent visibles. Aucun double débit de frais, aucun mélange P7/intraday.
4. **EA4**. Les rapports partiels ne justifient ni activation ni hausse du risque. Aucune modification des consommateurs de `ORDER_CONFIRMED`, des campagnes P7 ou du broker partagé.

## Vérification requise

- V1 : reproduire les trois non-contacts XRP/SOL du 13 décembre avec faits explicites ; tester un contact tardif confirmé trop tôt, une limite sans type et un MARKET.
- V2 : tester T+D−1, T+D, bougie absente/ambiguë, stop prioritaire long/short, preuve de prix, frais ou quantité discordante, issue manquante.
- V3 : tester deux produits, deux versions puis retour à la première, SHA absent, attribution inconnue/contradictoire, doublon et conflit.
- V4 : tester ouverture, renfort, réduction partielle, short, inversion, héritage, frais déjà imputés, résultat nul, aucune perte et aucune clôture.
- V5 : vérifier le rapprochement avec position à minuit, historique borné, reset, écart de plus d’un centime et export invalide. Vérifier qu’aucune trajectoire corrigée n’est annoncée.

## Amendement 2026-12-19 — P0.4, comparaison des issues différées EA1–EA4

Projeter les limites admises y compris sans fill : avant échéance PENDING, après échéance sans issue INCOMPLETE, expiration EXPIRE, priorité du stop CANCEL, confirmation FILL. Une annulation opérateur ou révocation est hors comparaison du contact et reste visible avec son motif. Une intention refusée avant admission ne crée pas de limite. Pour le PnL, ordonner les fills différés par heure effective et révision, non par date du cycle parent. Préserver la jointure des auteurs par identifiant du parent ; conserver une séparation des segments en cas de retour de version. Seuls les fills confirmés contribuent au réalisé et aux coûts. Ne pas assimiler parité à intention fixe et rejeu intégral.

Vérification requise : PR5 : échéance à minuit, confirmation tardive, aucune commission sur expiration, historique du 13 décembre identique. Voir [contrat et essais PR1–PR5](paper-passive-order.md).
