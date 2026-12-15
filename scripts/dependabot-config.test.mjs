import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const configUrl = new URL("../.github/dependabot.yml", import.meta.url);

const npmBlock = (config) => {
  const start = config.indexOf("package-ecosystem: npm");
  assert.notEqual(start, -1, "dependabot.yml has no npm update block");
  const next = config.indexOf("package-ecosystem:", start + 1);
  return config.slice(start, next === -1 ? undefined : next);
};

// Dependabot reads the pnpm workspace from "/" and bumps every member plus
// pnpm-lock.yaml in one PR (#38, #40). Listing members again opens one
// duplicate PR per member that cannot refresh the root lockfile (#42–#61;
// #43 fails `pnpm install --frozen-lockfile`).
test("the npm update block watches the workspace root only", async () => {
  const block = npmBlock(await readFile(configUrl, "utf8"));
  assert.doesNotMatch(
    block,
    /^\s*directories:/mu,
    '.github/dependabot.yml: use `directory: "/"` for npm; workspace members are covered by the root pnpm-lock.yaml',
  );
  assert.match(block, /^\s*directory:\s*"\/"\s*$/mu);
});

// vitest pins @vitest/coverage-v8 to its exact version. Majors are outside the
// minor-and-patch group, so Dependabot bumped them separately: #69 (vitest 5)
// and #71 (@vitest/coverage-v8 5) each split the pair and fail CI. A vitest
// group listed first takes every vitest update, majors included.
test("vitest and @vitest/* share one group listed before minor-and-patch", async () => {
  const block = npmBlock(await readFile(configUrl, "utf8"));
  const groups = block.indexOf("groups:");
  const vitest = block.indexOf("\n      vitest:", groups);
  const minor = block.indexOf("\n      minor-and-patch:", groups);
  const fix =
    '.github/dependabot.yml: add a `vitest` group with patterns "vitest" and "@vitest/*" before `minor-and-patch`';
  assert.ok(groups !== -1 && vitest !== -1 && (minor === -1 || vitest < minor), fix);
  const body = block.slice(vitest, minor === -1 ? undefined : minor);
  assert.match(body, /^\s*- "vitest"\s*$/mu, fix);
  assert.match(body, /^\s*- "@vitest\/\*"\s*$/mu, fix);
  assert.doesNotMatch(
    body,
    /update-types:/u,
    fix + " (no update-types, so majors are grouped too)",
  );
});
