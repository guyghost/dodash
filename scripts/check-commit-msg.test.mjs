import assert from "node:assert/strict";
import test from "node:test";
import { validTitle } from "./check-commit-msg.mjs";

test("accepts conventional titles, optional scopes, breaking changes and plain reverts", () => {
  for (const title of [
    "feat: ajouter un filtre",
    "fix(agent,models)!: change API\r\n\r\nBody",
    "docs: update README",
    "refactor!: remove legacy API",
    "test(ci): cover failure",
    "chore: update",
    "perf: cache",
    "ci: check",
    "build: bundle",
    "style: format",
    "revert: restore old behavior",
  ])
    assert.equal(validTitle(title), true, title);
});

test("rejects free text, autosquash, malformed headers and empty subjects", () => {
  for (const title of [
    "Specify checks",
    "Record results",
    "WIP",
    "fixup! feat: add",
    "squash! fix: remove",
    "Merge branch 'main'",
    "fix: WIP later",
    "fix: ",
    "fix:  ",
    "fix:\nbody",
    "fix:subject",
    "feat(): add",
    "feat(a,): add",
    "Fix: typo",
    "other: change",
    'Revert "fix: typo"',
    "revert(api): undo",
    "revert!: undo",
    "",
  ])
    assert.equal(validTitle(title), false, title);
});
