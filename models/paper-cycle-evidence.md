# P0.3 — Provenance des cycles et des exécutions paper

Statut : normatif (2026-12-19).

## Constat

Sur les [56 confirmations archivées](../docs/analysis/paper-execution-audit-2026-12-19.md), aucune ne contient une jointure cycle/version exploitable par [P0.2](paper-execution-audit.md). Pour neuf sorties limites, le stop à la décision n’est pas prouvé. Dans `interpreter.ts`, la protection après exécution peut remplacer la protection de décision. Dans `paper-order-store.ts`, `persistPaperOrderOutcome` exige l’égalité exacte des JSON du checkpoint et de l’intention. Ne pas enrichir ces JSON après coup.

## Résolution pure

```ts
declare function reducePaperCycleEvidence(previous: PaperCycleEvidence | null,
  event: PaperEvidenceEvent): PaperCycleEvidence
declare function projectPaperAuditExport(rows: readonly PaperEvidenceRow[],
  asOf: number): PaperAuditExport // AuditEvidence + executions: ExecutionEvidence[] + diagnostics
```

Ce registre décrit des faits déjà produits par la machine XState de trading. Il ne lui envoie aucun événement. Aucun calcul de prix, de stratégie ou de risque supplémentaire. L’horloge, les identifiants, les empreintes et SQLite appartiennent à la coquille. Aucun changement de convention avant P0.4.

### Identité et confiance

- Uniquement `executionMode: paper`, agent mono-produit ou portefeuille (intraday et P7 séparés). Clé logique : nom d’agent, session de capital, produit effectif, `cycleId`. En mono-produit le `product_id` SQL peut être nul : utiliser le produit figé à la création, jamais la configuration courante à la lecture.
- En mode de construction `paper` seulement, `apps/agent/cloudflare.config.ts` fournit `CF_VERSION_METADATA` via `bindings.versionMetadata()` (disponibilité vérifiée dans `cf` 1.1.0). Seul son `id` UUID valide dans le Worker agent prouve la version. `BUILD_SHA` hexadécimal facultatif, jamais substitué à l’UUID. Pas d’attribution par heure, version du dashboard, version du lecteur, sonde ou client HTTP. Une absence reste `UNKNOWN_VERSION`, y compris localement.
- Générer un identifiant durable au premier cycle instrumenté d’un livre et à chaque remplacement effectif du capital initial. Le conserver lors d’un redémarrage, d’une reprise ou d’un arrêt/reprise à capital inchangé. Le renouveler après reset de portefeuille autorisé et appliqué, jamais sur refus ou `RESET` technique de machine. Distinguer le premier segment instrumenté d’un historique complet (`TRUNCATED` si origine non démontrée).
- Empreinte de configuration : SHA-256 d’un JSON canonique versionné (clés triées récursivement, ordre des tableaux conservé), liste blanche de paramètres effectifs : produits, horizon, cadence, stratégies/options, indicateurs, politique paper, capital, risque, convention, courtage et coûts. Exclure secrets, horloge, état de position, identifiants et variables d’environnement brutes. Convention actuelle explicite `IMMEDIATE` pour les limites ; le type de chaque ordre reste distinct. Empreinte indisponible : `MISSING_CONFIGURATION`, isoler le cycle hors échantillon homogène.

### Événements du registre et effets

| Événement | État et faits figés | Point d’écriture |
| --- | --- | --- |
| `CYCLE_STARTED` | absent → `recording` : identité, heure UTC ms, version d’origine, empreinte et convention | premier checkpoint d’un nouveau cycle (`TradingAgent.checkpoint`), ou première persistance terminale si aucune étape intermédiaire pour un cycle neuf |
| `DECISION_RECORDED` | `recording` : version de décision, T clôture primaire validée, D durée de bougie, position avant ordre, protection applicable à T, type, sens, quantité, prix limite, identifiant client, coûts effectifs | figer après décision et avant soumission ; associer au checkpoint et à `persistOrderIntent`, sans lire la protection post-fill |
| `FILL_RECORDED` | `recording` → `executed` : version de soumission effective, identifiants, prix, quantité, frais, heure effective, quantité signée après et réalisé nullable | même transaction que la première confirmation conditionnelle de `submitStoredPaperOrder`, jamais à partir du seul `completed_at` |
| `CYCLE_COMPLETED` | `recording` ou `executed` → `sealed` : issue terminale, heure de fin, version de clôture distincte | deux branches de `persistCycle` : transaction de `persistPaperOrderOutcome` ou écriture ordinaire, y compris refus, erreurs et `NO_ACTION` |
| `EVIDENCE_REPLAYED` | doublon exact → état inchangé ; contradiction → `conflict` avec `CONFLICTING_EVIDENCE`, preuves originales conservées | `loadArtifacts`, reprise et `reconcileStoredPaperOrder` relisent les faits, sans réécrire l’origine ni rejouer un ordre |
| `CYCLE_PRUNED` | enlever les preuves du parent effectivement supprimé, jamais un cycle actif ou incertain | même purge que `dodash_cycles` et `dodash_orders` ; signaler un trou dans l’export |

`sealed` est immuable sauf signalement d’une contradiction ; `conflict` reste exclu de l’attribution automatique. Le registre n’introduit ni état `failed`/`halted` ni sortie de ces états de la machine mère sans `RESET`. Un redémarrage sur une ancienne ligne sans instrumentation ne crée pas une fausse origine. Capturer un changement de version entre étapes sans assimiler un simple lecteur à un auteur.

### Stockage et export local

1. Migration additive idempotente, colonnes dédiées ou table liée au cycle avec clé unique. Aucun changement de `artifacts_json`, `intent_json` ou `execution_json`. Écrire avec les transactions existantes ou envelopper les écritures synchrones associées dans `transactionSync` ; ne jamais attendre un calcul asynchrone dans la transaction. Métadonnée absente ≠ panne SQLite. En cas de panne, rollback et chemin `PERSISTENCE_FAILURE`/rapprochement existant ; ne pas substituer un rejet du broker ni relancer une soumission incertaine.
2. `priorStop: null` uniquement si absence démontrée ; sinon objet `{side, stopLossPrice}` valide à T ou champ omis (`UNKNOWN_STOP`). Jamais déduire le stop d’une protection après exécution. Les bougies de contrôle proviennent des observations archivées ou d’un export OHLC explicitement fourni. Ne jamais anticiper T+D, combler une lacune ni confondre deux observations concurrentes. En cas de relivraison de la même observation identifiée, ne la compter qu’une fois.
3. Adaptateur hors ligne pour le [script P0](../apps/agent/scripts/paper-execution-audit.mjs), sur export SQLite JSON fourni localement, sans endpoint supplémentaire. Émettre `cycles` (y compris sans fill), `executions`, `versions`, `bounds` et diagnostics. Préserver les identifiants réels ; tri UTC déterministe. Une seule version prouvée pour les étapes requises → attribution ; versions distinctes → conserver les deux preuves et `VERSION_CONFLICT` ; étape requise non prouvée → `UNKNOWN_VERSION`. Pour un fill, exiger origine, décision et exécution ; la version de simple clôture reste diagnostique. Pour un cycle sans ordre, conserver origine et version de décision si applicable. Ne pas exporter un fill en cours comme terminal ; isoler les conflits et cycles incomplets, signaler la couverture manquante. Ne pas déduire une variation d’équité de la seule somme des réalisations ; sans bornes fiables ou en cas de purge, `PARTIAL`.
4. `/state`, `/cycles`, `/pnl`, télémétrie et `archive-paper-state.mjs` restent inchangés : aucune donnée d’audit brute dans les réponses publiques. Aucune extraction distante, migration en production ou activation lors de ce lot local.

## Invariants

1. **CE1** — Au plus une preuve par étape et ordre, jamais d’écrasement à la reprise ; ni rétroattribution ni propagation de version.
2. **CE2** — La preuve de décision précède l’exécution ; la preuve du fill partage son sort transactionnel. Le journal comptable reste seul responsable du solde.
3. **CE3** — Aucun secret ni texte libre ne pilote une transition. Les données absentes réduisent la couverture, pas les contrôles de risque.
4. **CE4** — Aucun changement des ordres, soldes, protections, convention ou contrats publics. Respect de [INV-AR10](agent-runtime.md) et [INV-B2](paper-book-durability.md).

## Vérification requise

- C1 : binding paper seul, UUID absent/invalide, SHA seul, mauvais Worker, empreinte stable malgré permutation des clés et distincte sur modification des coûts.
- C2 : mono/multi, deux produits, intraday/P7, arrêt/reprise, reset refusé puis appliqué, ancienne ligne sans preuve et première capture tronquée.
- C3 : LIMIT à plat, réduction protégée, stop inconnu, MARKET, refus et `NO_ACTION`. Contrôler les octets des trois JSON existants, la protection avant/après et les heures effectives.
- C4 : panne avant/après confirmation, redémarrage sous une autre version, relivraison et contradiction, migration répétée, purge, absence de double débit et conservation des faits d’origine.
- C5 : export local → script P0.1/P0.2, couverture 100 % sur fixture complète, conflit et absence explicites, OHLC manquant, historique partiel, aucune fuite via réponses publiques. Rejouer l’archive du 13 décembre sans modifier son résultat.

## Amendement 2026-12-19 — P0.4, preuves différées CE1–CE4

Étendre convention à NEXT_PRIMARY_CLOSE et tracer LIMIT_ACCEPTED sans sceller ni inventer un fill. Conserver auteur de décision, T, D, stop et coûts ; inscrire à la résolution la bougie identifiée, auteur, motif fermé, heure effective, heure de commit et révision. Une expiration ou annulation terminale a sa propre preuve sans fill ; distinguer PRIOR_STOP de STOP_REQUESTED, KILL_SWITCH_ENGAGED et PERMISSION_REVOKED. Une limite en attente reste non terminale. Ne plus rejeter une heure T+D validée au seul motif que triggeredAt diffère. Empreinte et validation CLI doivent accepter les deux conventions sans changer les anciennes preuves.

Vérification requise : PR5 : export des quatre issues, changement de version entre décision et règlement, relivraison et absence de fuite publique. Voir [contrat et essais PR1–PR5](paper-passive-order.md).
