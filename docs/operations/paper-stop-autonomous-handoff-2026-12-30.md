# Pilote C — répétition des douze rôles, 30 décembre 2026

**Résultat : la remise fonctionne hors ligne. Le pilote reste en veille.** La répétition utilise les douze rôles de l’[organisation proposée](paper-stop-autonomous-issuers-2026-12-30.md), pas douze détenteurs indépendants. Les commandes ci-dessous ne lisent aucun dossier d’exploitation et ne transmettent rien. Même `complete` signifie `NOT_AUTHORIZED`.

## Reproduire

Depuis la racine, dépendances du projet installées, Node 22.23.3 et pnpm 11.23.0 pour cet essai :

```bash
pnpm --filter @dodash/models build
outil=apps/agent/test/stop-autonomous/early-handoff-cli.mjs
node --no-experimental-fetch "$outil"
node --no-experimental-fetch "$outil" --delay-ms 120000
node --no-experimental-fetch "$outil" --scenario SHORT_WATCH --delay-ms 60001
# Exemples de refus attendus (code 1)
node --no-experimental-fetch "$outil" --scenario MISSING_STOP
node --no-experimental-fetch "$outil" --scenario VETO
node --no-experimental-fetch "$outil" --delay-ms 240000
```

La [commande](../../apps/agent/test/stop-autonomous/early-handoff-cli.mjs) accepte `--scenario NOM` puis `--delay-ms N` (chacun facultatif, entier de 0 à 1 800 000 ms), ou `--interactive` seul. Codes de sortie : `0` exercice terminé, `1` refus ou arrêt de l’exercice, `2` commande bloquée. Une seule ligne JSON sur la sortie standard. L’avertissement expérimental de SQLite peut apparaître sur la sortie d’erreur.

**Mesurer une attente volontaire.** Depuis un terminal, exécuter `node --no-experimental-fetch "$outil" --interactive`. Entrée termine la mesure ; une autre touche, la déconnexion ou le délai maximum déclenche un veto. Ne saisir ni avis ni identité. `measuredMs` chronomètre uniquement cette attente, après assemblage. Les essais automatisés sur pseudo-terminal ont confirmé la distinction entre Entrée et veto ; ce ne sont pas des mesures de disponibilité humaine. En mode non interactif, seul `injectedMs` est renseigné : aucune attente réelle. La signature, le transport et la synchronisation ne sont pas chronométrés.

## Résultats

Le [banc](../../apps/agent/test/stop-autonomous/early-handoff.mjs) fixe une qualification fictive le 30 décembre à 18 h UTC, sans réservation. Le calendrier donne S le 31 à 00 h UTC **dans la simulation uniquement**. Défi à S − 30 min. La remise doit commencer et finir strictement après S − 5 min et avant la première des deux échéances : S ou fin de veille. La marge exprime la distance à cette borne haute, pas une garantie de départ.

| Scénario | Observation | Attente injectée | Résultat | Marge |
|---|---:|---:|---|---:|
| `NOMINAL` | S − 240 s | 0 ms | `complete` | 240 000 ms |
| `NOMINAL` | S − 240 s | 239 999 ms | `complete` | 1 ms |
| `NOMINAL` | S − 240 s | 240 000 ms | `EXPIRED` | 0 ms |
| `SHORT_WATCH` | S − 360 s | 60 000 ms | `INVALID_TIME` : trop tôt | 240 000 ms |
| `SHORT_WATCH` | S − 360 s | 60 001 ms | `complete` | 239 999 ms |
| `SHORT_WATCH` | S − 360 s | 299 999 ms | `complete` | 1 ms |
| `SHORT_WATCH` | S − 360 s | 300 000 ms | `EXPIRED` | 0 ms |

**47 exécutions séparées**, sans variables d’environnement et avec `fetch` désactivé. Comparaison externe de chaque champ JSON et du code de sortie :

- Pour les deux calendriers ci-dessus, 14 délais chacun (`0`, `59999`, `60000`, `60001`, `119999`, `120000`, `179999`, `239999`, `240000`, `240001`, `299999`, `300000`, `300001`, `1800000` ms) : 16 remises terminées, 3 prématurées, 9 expirées.
- `MISSING_<RÔLE>` pour chacun des douze rôles : 12 refus `INCOMPLETE`. `missing` désigne les rôles **non vérifiés** : sans `AUDITOR`, aucun des onze suivants n’est traité.
- `INVENTORY`, `SIGNATURE`, `PROOF`, `COMMAND`, `STALE_OBSERVER`, `BUDGET` : 6 refus `INVALID_PROOF`. `VETO` : `halted / STOP`, même après vérification de la signature `STOP`.

## Correspondance avec le [modèle K1–K3](../../models/paper-stop-autonomous-early.md) et sa [revue](../../models/paper-stop-autonomous-early.review.md)

| Exigence | Tests nommés |
|---|---|
| K1 — calendrier, défi unique, rôles, horloges, ordre, session et limites à 1 ms | [Réducteur](../../models/paper-stop-autonomous-handoff.test.ts) : `K1: only a valid first calendar`, `challenge at S−30 min`, `every missing role`, `only OBSERVER`, `session, phase`, `delivery starts`, `both delivery samples` |
| K1 — parité, veto, confirmation tardive, stabilité et remise à zéro | [XState](../../models/paper-stop-autonomous-handoff.machine.test.ts) : `K1: actor and reducer agree`, `rejection is closed and terminal` |
| K2 — commande figée, signatures, preuves, observation et budget | [Pièces détachées](../../apps/agent/test/stop-autonomous/early-handoff-checks.test.mjs) : `requires its own valid detached contribution`, `a second valid signed command`, `observer rejects stale`, `rejects proof substitution and rehashed false claims` |
| K2 — retrait individuel, veto, refus, relecture authentifiée, non-réutilisation, absence de genèse | [Intégration SQLite](../../apps/agent/test/stop-autonomous/early-handoff.test.mjs) : `twelve synthetic roles`, `withholding`, `rejects`, `a veto during collection`, `uncertain sync`, `respects both deadlines` |
| K3 — délais, terminal, confidentialité et arguments | [CLI](../../apps/agent/test/stop-autonomous/early-handoff-cli.test.mjs) : `CLI outputs only`, `rejects non-TTY`, `measured wait` |
| K3 — isolation des produits | [EARLY](../../apps/agent/test/stop-autonomous/early-stage.test.mjs) : `V3: two reproducible private builds` ; [x64](../../apps/agent/test/stop-autonomous/x64-stage.test.mjs) : `rejects substitutions in emitted code` ; comparaison avant/après ci-dessous |

Les 10 tests K1 et les 67 tests K2–K3 passent. Régression locale : `pnpm check` et `pnpm test --concurrency=1` réussis (20 tâches sur 20 chacun), 5 408 tests Vitest réussis dont ces 77 nouveaux tests, 31 ignorés. `pnpm lint` conserve deux avertissements CSS préexistants. Pour rejouer les contrôles ciblés après compilation :

```bash
pnpm --filter @dodash/models exec vitest run paper-stop-autonomous-handoff
pnpm --filter @dodash/agent exec vitest run test/stop-autonomous/early-handoff
```

**Produits inchangés.** Comparaison locale avant/après à sonde constante (`Date.UTC(2026, 11, 29, 2, 18)`), sans inventaire d’exploitation. Même contexte historique `7c1522992741aca3e10cc7d274bd6507613c8cffeae4f3040cee6a6cd6a982d2` et même contexte natif EARLY/x64 `8bb3cd0a746059730f4387624d6d2a71967663a890ea7d954643d29b973bfc4f`. Les deux compilations à blanc de chaque profil (quatre x64, deux EARLY) conservent les mêmes empreintes de code, cartes et configurations. SHA-256 des trois lignes comparées, contexte historique puis JSON de `buildX64Stage` et `buildEarlyStage` : `eb2b05c03b1dfa408d6471d84d654a20649fb1e78410f1170472ba3f053e6a03`. Aucune programmation installée.

## Ce qui reste à établir

Le même générateur de test crée les clés éphémères et deux jeux de pièces, dont une référence figée séparément. La vérification utilise le vrai comparateur de registre et la vraie admission, dans SQLite en mémoire. Elle ne prouve ni l’indépendance des émetteurs ni un délai d’exploitation. Aucune genèse, publication, permission R2, lecture marché ou suppression. Avant tout essai opérationnel, désigner les trois responsables et les administrateurs des neuf services, démontrer la séparation des accès et le veto indépendant, puis suivre les [prérequis d’exploitation](paper-stop-autonomous-supervision-2026-12-29.md). La qualification V7 et le lancement restent des décisions distinctes.
