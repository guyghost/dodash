import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";

function fixture(t, action = "") {
  const dir = mkdtempSync(join(process.cwd(), "node_modules/landing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "local");
  mkdirSync(cwd);
  const env = {
    HOME: dir,
    PATH: `${dir}:${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.org",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.org",
  };
  function run(command, args) {
    const result = spawnSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) throw result.error;
    return result;
  }
  function git(...args) {
    const result = run("git", args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  const commit = (title) => {
    git("add", ".");
    git("commit", "--allow-empty", "-m", title);
  };
  git("init", "-b", "main");
  mkdirSync(join(cwd, "scripts"));
  for (const file of ["land-main.sh", "check-commit-msg.mjs"]) {
    copyFileSync(new URL(file, import.meta.url), join(cwd, "scripts", file));
  }
  commit("legacy base");
  git("clone", "--bare", ".", "../remote");
  git("remote", "add", "origin", join(dir, "remote"));
  writeFileSync(
    join(dir, "pnpm"),
    `#!/bin/sh
set -e
echo "$1" >> "$HOME/calls"
${action}
`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "lake"), "#!/bin/sh\n", { mode: 0o755 });
  const land = (...args) => run("bash", ["scripts/land-main.sh", ...args]);
  const calls = () => readFileSync(join(dir, "calls"), "utf8");
  const remote = () => git("--git-dir=../remote", "rev-parse", "main");
  return { git, commit, write, land, calls, remote, dir, run };
}

test("dry run rebases a topic branch and leaves main untouched", (t) => {
  const { git, commit, write, land, calls, remote } = fixture(t);
  git("branch", "topic");
  write("upstream", "1");
  commit("docs: upstream");
  git("push", "origin", "main");
  const base = remote();
  git("switch", "topic");
  write("local", "2");
  commit("fix: local");
  const result = land("--dry-run");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("rev-parse", "HEAD^"), base);
  assert.equal(remote(), base);
  assert.equal(calls(), "verify:push\nverify:formal\n");
});

test("rejects untracked files, invalid messages and merges before running pnpm", (t) => {
  const { git, commit, write, land, dir } = fixture(t);
  write("file", "local");
  assert.match(land().stderr, /arbre de travail sale/);
  git("switch", "-c", "topic");
  commit("WIP");
  assert.equal(land().status, 1);
  git("switch", "main");
  git("merge", "--no-ff", "topic", "-m", "feat: merge");
  assert.match(land().stderr, /merge interdit avant rebase/);
  assert.throws(() => readFileSync(join(dir, "calls")), { code: "ENOENT" });
});

test("aborts a conflicting rebase and restores the local branch", (t) => {
  const { git, commit, write, land } = fixture(t);
  git("branch", "topic");
  write("file", "upstream");
  commit("docs: upstream");
  git("push", "origin", "main");
  git("switch", "topic");
  write("file", "local");
  commit("fix: local");
  const head = git("rev-parse", "HEAD");
  assert.match(land().stderr, /rebase annulé/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("branch", "--show-current"), "topic");
  assert.equal(git("status", "--porcelain"), "");
});

test("rechecks after concurrent advance and pushes only main", (t) => {
  const { git, commit, write, land, calls, remote } = fixture(
    t,
    `
if [ "$1" = verify:push ]; then
  git --git-dir=../remote update-ref refs/heads/main "$(git rev-parse advance)"
fi`,
  );
  git("switch", "-c", "advance");
  write("upstream", "1");
  commit("docs: upstream");
  git("push", "origin", "advance");
  git("switch", "main");
  write("local", "2");
  commit("fix: local");
  git("tag", "-a", "private", "-m", "private", "HEAD^");
  git("config", "push.followTags", "true");
  git("config", "remote.origin.mirror", "true");
  const result = land();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(remote(), git("rev-parse", "HEAD"));
  assert.equal(git("--git-dir=../remote", "tag"), "");
  assert.equal(calls(), "verify:push\nverify:formal\n".repeat(2));
});

test("dirty test output prevents publication", (t) => {
  const { commit, land, remote } = fixture(
    t,
    'if [ "$1" = verify:push ]; then touch dirty; fi',
  );
  const base = remote();
  commit("fix: local");
  const result = land();
  assert.match(result.stderr, /arbre de travail sale/);
  assert.equal(remote(), base);
});

test("worktrees wait for the shared lock", async (t) => {
  const { git, remote, dir } = fixture(t);
  git("worktree", "add", "-b", "other", "../other", "HEAD");
  const base = remote();
  const lock = join(dir, "local/.git/land-main.lock");
  mkdirSync(lock);
  const child = spawn("bash", ["scripts/land-main.sh"], {
    cwd: join(dir, "other"),
    env: {
      HOME: dir,
      PATH: `${dir}:${process.env.PATH}`,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let stderr = "";
  let released = false;
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
    if (!released && stderr.includes("attente du verrou")) {
      released = true;
      assert.equal(remote(), base);
      rmSync(lock, { recursive: true, force: true });
    }
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  assert.equal(released, true, stderr);
  assert.equal(code, 0, stderr);
});

test("rejects a clean HEAD change during verification", (t) => {
  const { commit, land, remote } = fixture(
    t,
    'git commit --allow-empty -m "fix: unexpected"',
  );
  const base = remote();
  commit("fix: local");
  assert.match(land().stderr, /HEAD modifié/);
  assert.equal(remote(), base);
});

test("CI rejects merges even when every title is valid", (t) => {
  const { git, commit, run, remote } = fixture(t);
  const check = () =>
    run("node", ["scripts/check-commit-msg.mjs", "--range", remote(), "HEAD"]);
  git("switch", "-c", "topic");
  commit("fix: local");
  assert.equal(check().status, 0);
  git("switch", "main");
  git("merge", "--no-ff", "topic", "-m", "feat: merge");
  assert.equal(check().status, 1);
});
