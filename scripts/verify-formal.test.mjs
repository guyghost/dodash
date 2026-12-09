import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canonicalizeOracleJson,
  scanLeanHygiene,
  stripLeanCommentsAndStrings,
} from "./verify-formal.mjs";

test("clean Lean code without escape hatches passes hygiene", () => {
  const source = [
    "-- sorry in a line comment is documentation only",
    "/- admit and axiom inside",
    "   /- a nested sorry comment -/",
    "   are stripped cleanly -/",
    'def label : String := "sorry unsafe axiom admit"',
    "theorem one_eq_one : 1 = 1 := rfl",
  ].join("\n");

  assert.deepEqual(scanLeanHygiene("DodashFormal/Sample.lean", source), []);
});

test("detects sorry, sorryAx, admit, axiom, and unsafe with exact line numbers", () => {
  const source = [
    "namespace Sample",
    "/- multi-line",
    "   comment -/",
    "axiom badAxiom : False",
    "theorem t1 : 1 = 2 := by",
    "  sorry",
    "theorem t2 : 2 = 3 := by admit",
    "unsafe def rawPtr : Nat := 0",
    "theorem t3 : False := sorryAx False false",
    "end Sample",
  ].join("\n");

  assert.deepEqual(scanLeanHygiene("DodashFormal/Bad.lean", source), [
    { path: "DodashFormal/Bad.lean", line: 4, token: "axiom" },
    { path: "DodashFormal/Bad.lean", line: 6, token: "sorry" },
    { path: "DodashFormal/Bad.lean", line: 7, token: "admit" },
    { path: "DodashFormal/Bad.lean", line: 8, token: "unsafe" },
    { path: "DodashFormal/Bad.lean", line: 9, token: "sorryAx" },
  ]);
});

test("recognizes double-quote char literals without hiding subsequent escapes", () => {
  const source = [
    "def quote1 : Char := '\"'",
    "def m' : Nat := 1",
    "theorem bogus : False := by sorry",
    "def quote2 : Char := '\"'",
    "def escapedQuote : Char := '\\''",
  ].join("\n");

  assert.deepEqual(scanLeanHygiene("DodashFormal/CharLit.lean", source), [
    { path: "DodashFormal/CharLit.lean", line: 3, token: "sorry" },
  ]);
});

test("identifiers merely containing forbidden substrings are not flagged", () => {
  const source = "def sorryCount : Nat := 0\ndef admittedOrder : Bool := true\n";
  assert.deepEqual(scanLeanHygiene("DodashFormal/Names.lean", source), []);
});

test("fails closed on unterminated Lean block comments or strings", () => {
  assert.throws(
    () => stripLeanCommentsAndStrings("/- unclosed comment sorry"),
    /UNTERMINATED_LEAN_BLOCK_COMMENT/u,
  );
  assert.throws(
    () => stripLeanCommentsAndStrings('def s := "unclosed string'),
    /UNTERMINATED_LEAN_STRING/u,
  );
});

test("canonicalizeOracleJson validates schema and formats deterministically", () => {
  const valid = JSON.stringify({
    schemaVersion: 1,
    toolchain: "leanprover/lean4:v4.36.0",
    tradingCycleVectors: [{ id: "c1", steps: [] }],
    riskVectors: [{ id: "r1" }],
  });
  const formatted = canonicalizeOracleJson(valid);
  assert.ok(formatted.endsWith("\n"));
  assert.equal(JSON.parse(formatted).schemaVersion, 1);

  assert.throws(
    () =>
      canonicalizeOracleJson(
        JSON.stringify({
          schemaVersion: 1,
          toolchain: "lean",
          tradingCycleVectors: [],
          riskVectors: [],
        }),
      ),
    /INVALID_ORACLE_SCHEMA/u,
  );
});
