import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const formalDir = path.join(repoRoot, "models", "formal");
const vectorsPath = path.join(formalDir, "oracle-vectors.json");

const FORBIDDEN_TOKENS = /\b(sorry|sorryAx|admit|axiom|unsafe)\b/gu;

const lineAt = (text, index) => text.slice(0, index).split("\n").length;

const isIdentChar = (ch) => ch !== undefined && /[A-Za-z0-9_']/u.test(ch);

const matchLeanCharLiteralLength = (source, index) => {
  if (source[index] !== "'" || isIdentChar(source[index - 1])) return 0;
  const c1 = source[index + 1];
  if (c1 === undefined || c1 === "\n") return 0;
  if (c1 === "\\") {
    const esc = source[index + 2];
    if (esc === undefined || esc === "\n") return 0;
    if (esc === "x") {
      if (
        /^[0-9a-fA-F]{2}'$/u.test(source.slice(index + 3, index + 6))
      ) {
        return 6;
      }
      return 0;
    }
    if (esc === "u") {
      if (
        /^[0-9a-fA-F]{4}'$/u.test(source.slice(index + 3, index + 8))
      ) {
        return 8;
      }
      return 0;
    }
    return source[index + 3] === "'" ? 4 : 0;
  }
  return c1 !== "'" && source[index + 2] === "'" ? 3 : 0;
};

/**
 * Strips Lean line comments (`-- ...`), nested block comments (`/- ... -/`),
 * character literals (`'...'`), and string literals (`"..."`) while preserving
 * newlines so line numbers stay exact. Fails closed on unterminated block
 * comments or string literals.
 */
export const stripLeanCommentsAndStrings = (source) => {
  if (typeof source !== "string") {
    throw new TypeError("INVALID_LEAN_SOURCE");
  }
  const out = [];
  let i = 0;
  let blockDepth = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (blockDepth > 0) {
      if (ch === "/" && next === "-") {
        blockDepth += 1;
        out.push(" ", " ");
        i += 2;
        continue;
      }
      if (ch === "-" && next === "/") {
        blockDepth -= 1;
        out.push(" ", " ");
        i += 2;
        continue;
      }
      out.push(ch === "\n" ? "\n" : " ");
      i += 1;
      continue;
    }

    if (ch === "/" && next === "-") {
      blockDepth = 1;
      out.push(" ", " ");
      i += 2;
      continue;
    }

    if (ch === "-" && next === "-") {
      while (i < source.length && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    const charLitLen = matchLeanCharLiteralLength(source, i);
    if (charLitLen > 0) {
      for (let k = 0; k < charLitLen; k += 1) out.push(" ");
      i += charLitLen;
      continue;
    }

    if (ch === '"') {
      out.push(" ");
      i += 1;
      let closed = false;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          out.push(" ", " ");
          i += 2;
          continue;
        }
        if (c === '"') {
          out.push(" ");
          i += 1;
          closed = true;
          break;
        }
        out.push(c === "\n" ? "\n" : " ");
        i += 1;
      }
      if (!closed) {
        throw new SyntaxError("UNTERMINATED_LEAN_STRING");
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  if (blockDepth !== 0) {
    throw new SyntaxError("UNTERMINATED_LEAN_BLOCK_COMMENT");
  }

  return out.join("");
};

export const scanLeanHygiene = (filePath, source) => {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("INVALID_LEAN_PATH");
  }
  const stripped = stripLeanCommentsAndStrings(source);
  const findings = [];
  FORBIDDEN_TOKENS.lastIndex = 0;
  for (const match of stripped.matchAll(FORBIDDEN_TOKENS)) {
    findings.push(
      Object.freeze({
        path: filePath,
        line: lineAt(stripped, match.index ?? 0),
        token: match[1],
      }),
    );
  }
  return Object.freeze(findings);
};

export const canonicalizeOracleJson = (rawJson) => {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    throw new TypeError("EMPTY_ORACLE_JSON");
  }
  const parsed = JSON.parse(rawJson);
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.schemaVersion !== 1 ||
    typeof parsed.toolchain !== "string" ||
    !Array.isArray(parsed.tradingCycleVectors) ||
    parsed.tradingCycleVectors.length === 0 ||
    !Array.isArray(parsed.riskVectors) ||
    parsed.riskVectors.length === 0
  ) {
    throw new Error("INVALID_ORACLE_SCHEMA");
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
};

const collectLeanFiles = (dir) => {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === ".lake") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectLeanFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".lean")) {
      files.push(full);
    }
  }
  return files.sort();
};

const resolveLakeBinary = () => {
  const elanLake = path.join(
    os.homedir(),
    ".elan",
    "bin",
    process.platform === "win32" ? "lake.exe" : "lake",
  );
  if (existsSync(elanLake)) return elanLake;
  return "lake";
};

const oracleBinaryPath = () =>
  path.join(
    formalDir,
    ".lake",
    "build",
    "bin",
    process.platform === "win32" ? "dodash-oracle.exe" : "dodash-oracle",
  );

const ensureDomainBuilt = () => {
  const domainDist = path.join(repoRoot, "packages", "domain", "dist", "index.js");
  if (existsSync(domainDist)) return;
  const tscBin = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  execFileSync(
    process.execPath,
    [tscBin, "-p", path.join(repoRoot, "packages", "domain", "tsconfig.build.json")],
    { cwd: repoRoot, stdio: "inherit" },
  );
};

const runVitestSuite = (workspaceDir, testFile) => {
  const vitestBin = path.join(workspaceDir, "node_modules", "vitest", "vitest.mjs");
  execFileSync(process.execPath, [vitestBin, "run", testFile], {
    cwd: workspaceDir,
    stdio: "inherit",
  });
};

const run = () => {
  const writeMode = process.argv.includes("--write-vectors");

  const leanFiles = collectLeanFiles(formalDir);
  if (leanFiles.length === 0) {
    process.stderr.write("Formal verification failed: no .lean files found.\n");
    process.exitCode = 1;
    return;
  }

  const findings = [];
  for (const fullPath of leanFiles) {
    const relPath = path.relative(repoRoot, fullPath);
    const source = readFileSync(fullPath, "utf8");
    findings.push(...scanLeanHygiene(relPath, source));
  }

  if (findings.length > 0) {
    for (const f of findings) {
      process.stderr.write(
        `Forbidden Lean escape hatch: ${f.path}:${f.line} (${f.token})\n`,
      );
    }
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Lean hygiene passed: ${leanFiles.length} files clean (0 sorry/admit/axiom/unsafe).\n`,
  );

  const lakeBin = resolveLakeBinary();
  execFileSync(lakeBin, ["build"], {
    cwd: formalDir,
    stdio: "inherit",
  });

  const oracleBin = oracleBinaryPath();
  if (!existsSync(oracleBin)) {
    throw new Error(`MISSING_ORACLE_BINARY: ${oracleBin}`);
  }
  const rawOracle = execFileSync(oracleBin, [], {
    cwd: formalDir,
    encoding: "utf8",
  });
  const canonicalOracle = canonicalizeOracleJson(rawOracle);

  if (writeMode) {
    writeFileSync(vectorsPath, canonicalOracle, "utf8");
    process.stdout.write(`Wrote canonical oracle vectors to ${vectorsPath}\n`);
    return;
  }

  if (!existsSync(vectorsPath)) {
    process.stderr.write(
      "Formal verification failed: models/formal/oracle-vectors.json is missing.\n",
    );
    process.exitCode = 1;
    return;
  }

  const committedOracle = readFileSync(vectorsPath, "utf8");
  if (committedOracle !== canonicalOracle) {
    process.stderr.write(
      "Formal verification failed: models/formal/oracle-vectors.json drifted from Lean spec. Run `node scripts/verify-formal.mjs --write-vectors`.\n",
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write("Oracle vector parity passed: live Lean output matches committed JSON.\n");

  ensureDomainBuilt();
  runVitestSuite(path.join(repoRoot, "models"), "formal-conformance.test.ts");
  runVitestSuite(
    path.join(repoRoot, "packages", "risk"),
    "test/formal-conformance.test.ts",
  );
  process.stdout.write("Formal verification complete: Lean proofs and TS conformance passed.\n");
};

if (
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  run();
}
