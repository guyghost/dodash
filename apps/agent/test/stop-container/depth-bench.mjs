import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { readSettlementSource } from "./settlement-source.mjs";

const [source, out] = process.argv.slice(2);
assert.equal(
	process.argv.length,
	4,
	"expected P2.1p directory and new directory",
);
function sourceHashes() {
	const { raw15, raw16 } = readSettlementSource(source);
	return [raw15, raw16, readFileSync(join(source, "portfolio.sqlite"))].map(
		snapshotDigest,
	);
}
const before = sourceHashes();
mkdirSync(out, { mode: 0o700 });
async function run(name, phases) {
	const file = join(out, `${name}.sqlite`);
	let result;
	for (const phase of phases) {
		const { stdout } = await promisify(execFile)(process.execPath, [
			join(import.meta.dirname, "depth-child.mjs"),
			source,
			file,
			phase,
		]);
		result = JSON.parse(stdout);
	}
	return {
		scenarios: result,
		sqliteSha256: snapshotDigest(readFileSync(file)),
	};
}
const direct = await run("direct", ["direct"]);
const restart = await run("restart", ["settle", "resume"]);
assert.deepEqual(restart, direct);
assert.deepEqual(before, sourceHashes());
const { both, reverse, deep, eth, control, thin, miss } = direct.scenarios;
assert.equal(both.finalHash, reverse.finalHash);
assert.deepEqual(both.fills, reverse.fills);
assert.ok(both.fills[0].price < deep.fills[0].price);
assert.equal(both.fills[0].lastTradeAt, deep.fills[0].lastTradeAt);
assert.notEqual(eth.fills[0].lastTradeAt, both.fills[0].lastTradeAt);
assert.equal(control.fills.length, 0);
for (const veto of [thin, miss]) {
	assert.deepEqual(veto.fills, [both.fills[1]]);
	assert.equal(veto.status, "halted");
	assert.equal(veto.steps.length, 0);
}
console.log(
	JSON.stringify(
		{
			protocol: "P2.1t",
			node: process.versions.node,
			sourceSha256: before[0],
			restartAfter: "SETTLED",
			...direct,
		},
		null,
		2,
	),
);
