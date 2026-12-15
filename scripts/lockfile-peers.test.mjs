import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const lockUrl = new URL("../pnpm-lock.yaml", import.meta.url);

const unquote = (value) => value.trim().replace(/^['"]|['"]$/gu, "");

// Lines of a top-level lockfile section, without its header.
const section = (lines, name) => {
  const start = lines.indexOf(name + ":");
  if (start === -1) return [];
  let end = start + 1;
  while (end < lines.length && (lines[end] === "" || /^\s/u.test(lines[end]))) end += 1;
  return lines.slice(start + 1, end);
};

// Map of key -> body lines for entries at the given indentation.
const entries = (lines, indent) => {
  const out = new Map();
  let body = null;
  const keyPattern = new RegExp("^ {" + indent + "}(\\S.*?):\\s*$", "u");
  for (const line of lines) {
    const key = line.match(keyPattern);
    if (key !== null) {
      body = [];
      out.set(unquote(key[1]), body);
    } else if (body !== null) {
      body.push(line);
    }
  }
  return out;
};

// Resolved versions of the dependencies each workspace member declares.
const directDependencies = (lines) => {
  const direct = new Map();
  for (const body of entries(section(lines, "importers"), 2).values()) {
    let dependency = null;
    for (const line of body) {
      const declared = line.match(/^ {6}(\S.*?):\s*$/u);
      if (declared !== null) {
        dependency = unquote(declared[1]);
        continue;
      }
      const resolved = line.match(/^ {8}version: (\S+)/u);
      if (dependency === null || resolved === null || resolved[1].startsWith("link:")) continue;
      if (!direct.has(dependency)) direct.set(dependency, new Set());
      direct.get(dependency).add(resolved[1].split("(")[0]);
    }
  }
  return direct;
};

// Exact peer pins ("4.1.11", not a range) a resolved package declares.
const exactPeers = (body) => {
  const peers = [];
  let inPeers = false;
  for (const line of body) {
    if (/^ {4}\S/u.test(line)) inPeers = /^ {4}peerDependencies:/u.test(line);
    const peer = inPeers ? line.match(/^ {6}(\S.*?): (\S.*)$/u) : null;
    if (peer !== null && /^\d+\.\d+\.\d+$/u.test(unquote(peer[2]))) {
      peers.push([unquote(peer[1]), unquote(peer[2])]);
    }
  }
  return peers;
};

// vitest pins @vitest/coverage-v8 to its exact version, and the reverse.
// Dependabot bumps majors one package at a time, so #69 (vitest 5 alone) and
// #71 (@vitest/coverage-v8 5 alone) each leave the pair split: "Running mixed
// versions is not supported", then coverage fails.
export const peerMismatches = (lockfile) => {
  const lines = lockfile.split("\n");
  const direct = directDependencies(lines);
  const packages = entries(section(lines, "packages"), 2);
  const problems = new Set();
  for (const [name, versions] of direct) {
    for (const version of versions) {
      for (const [peer, required] of exactPeers(packages.get(name + "@" + version) ?? [])) {
        const installed = [...(direct.get(peer) ?? [])];
        if (installed.length === 0 || installed.every((have) => have === required)) continue;
        problems.add(
          name + "@" + version + " requires " + peer + "@" + required +
            ", but the workspace resolves " + peer + "@" + installed.join(", ") +
            ": bump " + name + " and " + peer + " together",
        );
      }
    }
  }
  return [...problems];
};

test("direct dependencies satisfy each other's exact peer pins", async () => {
  assert.deepEqual(peerMismatches(await readFile(lockUrl, "utf8")), []);
});
