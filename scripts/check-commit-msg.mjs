import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const header =
  /^(?:(?:feat|fix|docs|refactor|test|chore|perf|ci|build|style)(?:\([\w./@-]+(?:,[\w./@-]+)*\))?!?|revert): (\S.*)$/u;

export function validTitle(message) {
  const subject = header.exec(message.split(/\r?\n/u, 1)[0])?.[1];
  return Boolean(
    subject && !/(?:\bWIP\b|^fixup!|^squash!|^Merge branch\b)/iu.test(subject),
  );
}

function check(message, id) {
  if (!validTitle(message)) {
    console.error(
      `${id}: titre invalide. Exemple attendu : fix(agent): corriger le calcul`,
    );
    process.exitCode = 1;
  }
}

function checkRange(base, head) {
  const log = execFileSync(
    "git",
    [
      "log",
      "--no-show-signature",
      "-z",
      "--format=%H %P%n%B",
      `${base}..${head}`,
      "--",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const entry of log.split("\0")) {
    if (!entry) continue;
    const newline = entry.indexOf("\n");
    const [id, ...parents] = entry.slice(0, newline).split(" ");
    if (parents.length > 1) {
      console.error(`${id}: merge interdit`);
      process.exitCode = 1;
    }
    check(entry.slice(newline + 1), id);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [file, base, head] = process.argv.slice(2);
  if (file === "--range") checkRange(base, head);
  else check(readFileSync(file, "utf8"), file);
}
