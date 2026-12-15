import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

// packageManager is the only pnpm pin: Corepack reads it for every install.
// A pnpm devDependency is a second pin that Dependabot bumps alone. It drifted
// from packageManager in August (71f2706 realigned them by hand), and the
// pnpm 12 bumps (#41, #72) fail pnpm install on ERR_PNPM_IGNORED_BUILDS.
test("packageManager is the only pnpm pin", async () => {
  const manifests = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file === "package.json" || file.endsWith("/package.json"));

  const offenders = [];
  for (const manifest of manifests) {
    const pkg = JSON.parse(await readFile(new URL(manifest, root), "utf8"));
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      if (pkg[field]?.pnpm !== undefined) offenders.push(manifest + " (" + field + ")");
    }
  }

  assert.deepEqual(
    offenders,
    [],
    "pnpm is declared as a dependency in " +
      offenders.join(", ") +
      ': remove it and pin pnpm only in "packageManager" in package.json',
  );

  const rootPkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  assert.match(
    rootPkg.packageManager ?? "",
    /^pnpm@\d+\.\d+\.\d+$/,
    'package.json: pin pnpm with an exact "packageManager": "pnpm@<version>"',
  );
});
