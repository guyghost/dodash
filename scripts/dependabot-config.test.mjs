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
