#!/usr/bin/env bash
set -euo pipefail

die() { echo "land:main: $*" >&2; exit 1; }

if [[ ${1:-} == -- ]]; then shift; fi
[[ $# == 0 || ( $# == 1 && ${1:-} == --dry-run ) ]] || die "usage: pnpm land:main [--dry-run]"
root=$(git rev-parse --show-toplevel)
cd "$root"
common=$(git rev-parse --git-common-dir)
lock="$common/land-main.lock"
waiting=0
until mkdir "$lock" 2>/dev/null; do
  [[ -d "$lock" ]] || die "impossible de créer le verrou ($lock)"
  if [[ $waiting == 0 ]]; then
    echo "land:main: attente du verrou ($lock). Si aucune publication ne tourne, supprimer ce répertoire." >&2
    waiting=1
  fi
  sleep 1
done
branch=$(git symbolic-ref -q HEAD) || { rmdir "$lock"; die "branche locale requise"; }
trap 'rmdir "$lock"' EXIT
trap 'exit 1' HUP INT TERM

clean() {
  local status
  status=$(git status --porcelain --untracked-files=all --ignore-submodules=none)
  [[ -z "$status" ]] || die "arbre de travail sale"
}

gitdir=$(git rev-parse --git-dir)
[[ ! -d "$gitdir/rebase-merge" && ! -d "$gitdir/rebase-apply" ]] || die "rebase déjà en cours"
clean
git fetch origin main
base=$(git rev-parse FETCH_HEAD)

for attempt in 1 2 3; do
  merge=$(git rev-list --merges -1 "$base..HEAD")
  [[ -z "$merge" ]] || die "merge interdit avant rebase ($merge)"
  if ! git -c rebase.updateRefs=false rebase --no-autostash "$base"; then
    git rebase --abort
    die "rebase annulé"
  fi

  head=$(git rev-parse HEAD)
  git merge-base --is-ancestor "$base" "$head" || die "base absente"
  node scripts/check-commit-msg.mjs --range "$base" "$head"
  pnpm verify:push
  if command -v lake >/dev/null || [[ -x "$HOME/.elan/bin/lake" ]]; then
    pnpm verify:formal
  else
    echo "Attention : Lake absent, seule la CI exécutera verify:formal." >&2
  fi

  clean
  [[ $(git symbolic-ref -q HEAD) == "$branch" && $(git rev-parse HEAD) == "$head" ]] || die "HEAD modifié"
  if [[ ${1:-} == --dry-run ]]; then
    echo "Simulation terminée pour $head, aucun push."
    exit 0
  fi

  if result=$(LC_ALL=C git -c remote.origin.mirror=false push --porcelain --no-follow-tags --recurse-submodules=no origin HEAD:main); then
    echo "$result"
    exit 0
  fi
  echo "$result" >&2
  [[ $attempt -lt 3 && "$result" == *"[rejected]"* ]] || die "push refusé"
  git fetch origin main
  next=$(git rev-parse FETCH_HEAD)
  [[ "$next" != "$base" ]] && git merge-base --is-ancestor "$base" "$next" || die "aucune avancée de main"
  base=$next
  echo "main a avancé, reprise des contrôles." >&2
done
