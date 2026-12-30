# Publier sur main

Après installation, `pnpm prepare` permet de réinstaller les hooks Git.
Le hook `commit-msg` vérifie la première ligne. Le corps est libre.

- Types admis pour `type(scope)!: sujet` — `feat`, `fix`, `docs`, `refactor`,
  `test`, `chore`, `perf`, `ci`, `build`, `style`.
- Le scope et le `!` sont facultatifs. Exemple avec deux scopes
  `feat(agent,models)!: modifier le contrat`.
- Pour annuler, utiliser uniquement `revert: sujet`. Les sujets vides,
  `WIP`, `fixup!`, `squash!` et `Merge branch` sont refusés. Les tags sont hors périmètre.

## File locale

Depuis `main` ou une branche locale propre, lancer `pnpm land:main --dry-run`.
**La simulation peut rebaser la branche locale.** Elle omet uniquement le push.
Un autre lancement dans le même dépôt, même depuis un autre worktree, attend
la libération du verrou. Ce verrou ne synchronise pas plusieurs machines :
le push fast-forward et les nouvelles tentatives gèrent ces conflits.

`pnpm land:main` récupère `origin/main`, refuse les merges à publier et annule
le rebase en cas de conflit. Après contrôle des titres, il lance `verify:push`
puis `verify:formal` si Lake est disponible. La CI exécute toujours les preuves
après réussite de `verify:push`. Le script vérifie à nouveau la branche, le SHA
et l’arbre avant de pousser uniquement vers `main` en fast-forward. Le hook `pre-push` reste actif et rejoue `verify:push`. Si le serveur refuse le push
après une avancée de `main`, la file recommence tous les contrôles, avec trois
tentatives au total.

Si le rebase modifie `pnpm-lock.yaml`, lancer `pnpm install --frozen-lockfile`
avant de relancer la publication si la vérification échoue.

## CI et revue asynchrone facultative

Le job `commits` contrôle les titres et la linéarité de `before..after` pour
chaque push sur `main` et de `base..head` pour les PR. Chaque push sur `main`
conserve son contrôle des commits ; un push plus récent peut annuler le job
`verify` précédent. Le déploiement reste manuel.

La revue IA n'est pas activée par cette configuration. Pour l'ajouter :

1. Créer un workflow séparé déclenché uniquement par `push` sur `main`, avec
   `permissions: contents: read` et `persist-credentials: false`.
2. Pour Codex, limiter l'accès au secret `OPENAI_API_KEY` à l'environnement
   GitHub réservé à `main`, puis exécuter `openai/codex-action` épinglée sur
   un SHA, avec `sandbox: read-only`, sur `git diff --no-ext-diff "$BASE" "$AFTER"`.
   Localement, `codex review --commit <sha>` permet de relire un commit.
3. Publier seulement le rapport dans `GITHUB_STEP_SUMMARY`. Pour P0/P1, le
   mainteneur prépare un commit `revert: …` ou un correctif via `pnpm land:main`.
4. Pour Bugbot, Cursor documente principalement la revue de pull requests :
   activer l'intégration GitHub pour les PR restantes ; pour les pushes directs,
   utiliser une intégration externe abonnée aux événements `push` de `main`.

Ne jamais utiliser `pull_request_target` ni exposer de secret aux forks.
Aucun droit d'écriture, aucun déploiement et aucun passage en mode live.
Le LLM émet des observations et ne décide d'aucune transition.
