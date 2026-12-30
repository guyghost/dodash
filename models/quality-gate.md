# Modèle des quality gates Git et CI

`qualityGateMachine` est la source de vérité du workflow de validation. Les
hooks Git et GitHub Actions projettent les mêmes étapes ; aucun résultat textuel
ou LLM ne choisit une transition.

## États et transitions

```text
idle
  → validatingEnvironment
  → auditingDependencies
  → scanningSecrets
  → checking
      ├─ pre-commit → passed
      └─ pre-push | ci → testing → building → testingArtifact → passed
```

Le chemin `pre-commit`, volontairement court, va directement de
`validatingEnvironment` à `checking`. Les chemins `pre-push` et `ci` exécutent
l'audit de dépendances et le scan de secrets avant le check statique.

Chaque étape active accepte uniquement son événement de succès, son événement
d’échec fermé ou `CANCEL_REQUESTED`. Un échec mène à `failed` avec un code et
une étape typés. Seul `RETRY_REQUESTED` relance depuis la validation de
l’environnement ; il n’existe aucun retry automatique. `passed` et `cancelled`
sont terminaux.

## Projection état → effet

| Source / état | Effet autorisé | Événement produit |
| --- | --- | --- |
| CI / `validatingEnvironment` | `pnpm install --frozen-lockfile` avec Node 22 et pnpm épinglé | `ENVIRONMENT_VALIDATED`, `ENVIRONMENT_FAILED` |
| hook local / `validatingEnvironment` | vérifier que le gestionnaire et les dépendances installées sont disponibles | `ENVIRONMENT_VALIDATED`, `ENVIRONMENT_FAILED` |
| pre-push, CI / `auditingDependencies` | `pnpm audit --audit-level=high` | `DEPENDENCY_AUDIT_PASSED`, `DEPENDENCY_AUDIT_FAILED` |
| pre-push, CI / `scanningSecrets` | `pnpm scan:secrets` sur les fichiers suivis | `SECRET_SCAN_PASSED`, `SECRET_SCAN_FAILED` |
| toutes / `checking` | `pnpm check` | `CHECK_PASSED`, `CHECK_FAILED` |
| pre-push, CI / `testing` | `pnpm test` | `TESTS_PASSED`, `TESTS_FAILED` |
| pre-push, CI / `building` | `pnpm build` | `BUILD_PASSED`, `BUILD_FAILED` |
| pre-push, CI / `testingArtifact` | `pnpm --filter @dodash/dashboard test:sites` | `ARTIFACT_TESTS_PASSED`, `ARTIFACT_TESTS_FAILED` |

Le hook `pre-commit` privilégie le feedback rapide et s’arrête après le check
statique. Le hook `pre-push` exécute le gate complet identique au job CI.

## Invariants

1. Un commit est refusé si le check statique échoue.
2. Un push est refusé si un check, test, build ou test d’artefact échoue.
3. Un checkout CI propre construit les dépendances workspace requises avant de
   vérifier leurs consommateurs.
4. Le gate CI et le gate pre-push appellent une commande racine commune ; leur
   séquence ne peut pas dériver silencieusement.
5. Une étape suivante ne démarre jamais après un échec ou une annulation.
6. `--no-verify` peut contourner un hook local, mais ne désactive jamais les
   déclencheurs CI sur pull request et push vers `main`.
7. Le déploiement n’appartient pas au gate : il reste manuel, séparé, et dépend
   d’un gate CI réussi ainsi que des permissions de l’environnement production.
8. Aucun secret de production n’est requis pour vérifier un changement.
9. Aucun texte libre et aucun LLM ne pilote une transition.
10. Un push ou une CI est refusé si une vulnérabilité `critical`/`high` ou un
    secret suivi est détecté.
11. Le scan de secrets est déterministe, ne lit que les fichiers suivis et
    refuse une erreur d'outil au lieu de la traiter comme un scan vide.

## Publication locale autour du gate

Le hook `commit-msg` refuse un titre non conventionnel. Sur push et PR, la CI
contrôle chaque nouveau titre et refuse tout commit à plusieurs parents.
Chaque push sur `main` conserve son contrôle des commits ; le job `verify` peut être annulé par un push plus récent.

`land:main` attend et prend le verrou commun aux worktrees puis, sur branche propre,
récupère `main`, refuse les merges locaux et rebase. Un conflit annule le rebase.
Titres et linéarité valides → `verify:push` → `verify:formal` si Lake disponible
(sinon avertissement) → contrôle du SHA et de la propreté → fin en simulation
ou push fast-forward de la seule branche `main`. Seul un rejet avec avancée
distante confirmée relance la séquence complète (trois essais au total).
Tout autre échec arrête la publication. La sortie libère le verrou acquis.
