#!/usr/bin/env bash
# Rebuild the published relay in isolation, then run today's local delivery test.
set -euo pipefail
case "${1:-delivery}" in
  delivery|feed) target=${1:-delivery} ;;
  *) echo 'Expected delivery or feed' >&2; exit 2 ;;
esac
repo=$(git rev-parse --show-toplevel)
cd "$repo"
base=$(mktemp -d)
trap 'rm -rf -- "$base"' EXIT
ref=b707ce232f0bbfb0c93a84d5c0c749dd6dc72610
lab=apps/agent/test/stop-cloud
git archive "$ref" models "$lab" apps/agent/package.json tsconfig.base.json package.json | tar -x -C "$base"
(
  cd "$base"
  mkdir -p node_modules/.pnpm models/node_modules apps/agent/node_modules/@dodash "$lab/node_modules"
  # The bundler embeds relative module paths. Preserve the original pnpm layout.
  cp -R "$repo/node_modules/.pnpm/xstate@5.33.5" node_modules/.pnpm/
  ln -s ../../node_modules/.pnpm/xstate@5.33.5/node_modules/xstate models/node_modules/xstate
  ln -s "$repo/models/node_modules/vitest" models/node_modules/vitest
  ln -s "$repo/node_modules/cf" node_modules/cf
  ln -s "$base/models" apps/agent/node_modules/@dodash/models
  ln -s "$repo/apps/agent/node_modules/wrangler" "$lab/node_modules/wrangler"
  "$repo/node_modules/.bin/tsc" -p models/tsconfig.build.json
  cd "$lab"
  "$repo/node_modules/.bin/cf" deploy --dry-run --no-provision
) >&2
STOP_DELIVERY_BUNDLE="$base/$lab/.cloudflare/output/v1/workers/default" node "$lab/workerd-$target.mjs"
