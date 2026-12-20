// Offline: node packages/backtest/scripts/generate-abc-endurance.mjs [--write]
// Default is a read-only check. Explicit regeneration only after both passes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { enduranceProof } from "../../../apps/agent/test/abc-endurance/proof.ts";
import { replayDemo } from "./abc-demo-replay.mjs";

const oracle = new URL(
	"../../../apps/agent/test/abc-endurance/oracle.json",
	import.meta.url,
);
const demo = readFileSync(
	new URL("../../../apps/dashboard/src/abc/demo.json", import.meta.url),
	"utf8",
);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const demoHash =
	"81d5279326ad5727cba28d965f20ae2d4e5d6c2577e1059d2407d7e15e2c669c";
assert.equal(digest(demo), demoHash, "PUBLIC_DEMO_CHANGED");

async function generate() {
	const proofs = [];
	let snapshots = 0,
		decisions = 0,
		diverged = false;
	const json = await replayDemo((inputs) => {
		proofs.push(enduranceProof(inputs));
		snapshots += Object.values(inputs.indicators).flat().filter(Boolean).length;
		for (const result of Object.values(inputs.results))
			decisions += result.decisions.length;
		const { B, C } = inputs.results;
		if (B.decisions.some((row, i) => row.equity !== C.decisions[i].equity))
			diverged = true;
	});
	assert.equal(digest(json), demoHash, "PUBLIC_PROJECTION_MISMATCH");
	assert.equal(proofs.length, 144);
	assert.equal(decisions, 1728);
	assert.equal(snapshots, 580);
	assert(diverged, "EXPECTED_BC_DIVERGENCE");
	return `${JSON.stringify({ version: "P1.7f-v1", demoHash, proofs }, null, "\t")}\n`;
}
const frozen = await generate();
assert.equal(
	digest(await generate()),
	digest(frozen),
	"NONDETERMINISTIC_PROOF",
);
if (process.argv.length === 3 && process.argv[2] === "--write")
	writeFileSync(oracle, frozen);
assert.equal(
	digest(readFileSync(oracle)),
	digest(frozen),
	"FROZEN_PROOF_MISMATCH",
);
console.log(
	`Two identical SWI passes, 144 public prefixes, 580 snapshots, 1728 decisions per pass. Oracle SHA256 ${digest(frozen)}`,
);
