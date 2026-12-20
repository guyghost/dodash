// P1.9 V2, offline. Run under Node 22.15+ with SWI-Prolog and built dependencies:
// node packages/backtest/scripts/abc-pilot-numeric.mjs /opt/homebrew/bin/node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { calibrateConfidence } from "@dodash/models";
import {
	createBreakoutStrategy,
	createEmaCrossStrategy,
} from "@dodash/strategies";
import { enduranceProof } from "../../../apps/agent/test/abc-endurance/proof.ts";
import { replayDemo } from "./abc-demo-replay.mjs";
import { abcConfig, strategyOptions } from "./parity-config.ts";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (path) => readFileSync(new URL(path, import.meta.url));
const frozen = read("../../../apps/agent/test/abc-endurance/oracle.json");
assert.equal(
	sha256(frozen),
	"9a88667ce135b88879ed32a93a4496e4e4231bd3a12def174447a5fcf19a8c94",
);
const oracle = JSON.parse(frozen);
assert.equal(oracle.proofs.length, 144);
assert.equal(
	sha256(read("../../../apps/dashboard/src/abc/demo.json")),
	oracle.demoHash,
);
const focus = [4, 46, 63, 110];
const profile = strategyOptions.emaBreakoutCalibration;
assert.equal(profile, "POWER_QUARTER");

// Evaluate the original undecorated strategies separately. Neither their raw
// values nor the diagnostic exponentiation are fed back into the replay.
const strategies = [
	createEmaCrossStrategy(strategyOptions.ema),
	createBreakoutStrategy(strategyOptions.breakout),
];
function isolate(inputs, previous) {
	const raw = {};
	for (const [productId, candles] of Object.entries(
		inputs.results.A.next.candles,
	)) {
		for (const strategy of strategies) {
			const signal = strategy.evaluate({
				productId,
				candles,
				indicators: inputs.indicators[productId].at(-1),
				previousIndicators: previous[productId].at(-1),
			});
			assert(signal.ok);
			const { confidence: x, side } = signal.value;
			if (side === "HOLD") continue;
			const power = x ** (1 / 4);
			assert.equal(calibrateConfidence(profile, x).value, power);
			raw[`${productId}:${strategy.id}`] = { x, power, side };
		}
	}
	return {
		raw,
		decisions: Object.fromEntries(
			Object.entries(inputs.results).map(([arm, r]) => [arm, r.decisions]),
		),
	};
}

// The flag is diagnostic only. Do not change the default runtime, oracle or trading code.
const compatibilityFlag = "--no-use-std-math-pow";
async function checkTau(windows) {
	const { computeIndicators } = await import("@dodash/indicators-prolog");
	assert.equal(windows.length, focus.length * abcConfig.products.length);
	for (const { candles, expected } of windows) {
		assert.equal(candles.length, abcConfig.warmup);
		const computed = await computeIndicators(candles, abcConfig.indicators);
		assert(computed.ok);
		assert.deepEqual(computed.value, expected);
	}
	return {
		flag: compatibilityFlag,
		tauBatches: focus,
		tauSnapshots: windows.length,
	};
}
async function sample(compat = false) {
	const windows = [];
	if (compat) assert.deepEqual(process.execArgv, [compatibilityFlag]);
	const differences = [],
		traces = {};
	let previous,
		count = 0,
		decisions = 0,
		operations = 0,
		omissions = 0;
	const demo = await replayDemo((inputs) => {
		const proof = enduranceProof(inputs);
		const reference = oracle.proofs[count++];
		assert.deepEqual(Object.keys(proof).sort(), Object.keys(reference).sort());
		for (const field of Object.keys(proof))
			if (proof[field] !== reference[field])
				differences.push({ batch: count, field });
		for (const r of Object.values(inputs.results)) {
			decisions += r.decisions.length;
			operations += r.operations.length;
			omissions += r.omitted.length;
		}
		if (focus.includes(count)) {
			traces[count] = isolate(inputs, previous);
			if (compat)
				for (const id of abcConfig.products)
					windows.push({
						candles: inputs.results.A.next.candles[id],
						expected: inputs.indicators[id].at(-1),
					});
		}
		previous = inputs.indicators;
	});
	assert.equal(count, 144);
	assert.equal(decisions, 1728);
	assert.equal(sha256(demo), oracle.demoHash);
	return {
		...(compat ? { compatibility: await checkTau(windows) } : {}),
		node: process.version,
		v8: process.versions.v8,
		count,
		decisions,
		operations,
		omissions,
		differences,
		traces,
	};
}

function bits(x) {
	const buffer = Buffer.alloc(8);
	buffer.writeDoubleBE(x);
	return buffer.readBigUInt64BE();
}

// Exhaustive field comparison within every divergent batch. The six V1
// hashes above are always compared in full, without edited decision rows.
function explain(batch, left, right) {
	const changes = [];
	for (const arm of ["A", "B", "C"]) {
		for (const [i, { signals, ...row }] of left.decisions[arm].entries()) {
			const { signals: other, ...rest } = right.decisions[arm][i];
			assert.deepEqual(rest, row);
			assert.equal(signals.length, other.length);
			for (const [j, { confidence: node22, ...signal }] of signals.entries()) {
				const { confidence: node26, ...target } = other[j];
				assert.deepEqual(target, signal);
				if (node22 === node26) continue;
				const key = `${row.productId}:${signal.strategyId}`;
				const a = left.raw[key],
					b = right.raw[key];
				assert.equal(a.side, signal.side);
				assert.equal(b.side, signal.side);
				assert.equal(a.x, b.x);
				assert.equal(node22, a.power);
				assert.equal(node26, b.power);
				const ulps = Number(bits(node26) - bits(node22));
				assert.equal(Math.abs(ulps), 1);
				changes.push({
					batch,
					arm,
					key,
					x: a.x,
					node22,
					node26,
					ulps,
					admission: row.admission,
				});
			}
		}
	}
	assert(changes.length > 0);
	return changes;
}

if (process.argv[2] === "--sample") {
	assert(
		process.argv.length === 3 ||
			(process.argv.length === 4 && process.argv[3] === "--compat-v1"),
	);
	process.stdout.write(
		JSON.stringify(await sample(process.argv[3] === "--compat-v1")),
	);
} else {
	assert.equal(process.versions.node.split(".")[0], "22");
	const compat = process.argv[3] === "--compat-v1";
	assert.equal(
		process.argv.length,
		compat ? 4 : 3,
		"Pass the Node 26 executable and optionally --compat-v1",
	);
	const { traces: left, ...baseline } = await sample();
	assert.deepEqual(baseline.differences, [], "Node 22 is not the V1 reference");
	const { traces: right, ...target } = JSON.parse(
		execFileSync(
			process.argv[2],
			[
				...(compat ? [compatibilityFlag] : []),
				fileURLToPath(import.meta.url),
				"--sample",
				...(compat ? ["--compat-v1"] : []),
			],
			{ encoding: "utf8" },
		),
	);
	assert.match(target.node, /^v26\./);
	if (compat)
		assert.deepEqual(target.compatibility, {
			flag: compatibilityFlag,
			tauBatches: focus,
			tauSnapshots: 16,
		});
	const changes = [];
	if (target.differences.length) {
		assert.deepEqual(
			target.differences,
			focus.map((batch) => ({ batch, field: "decisions" })),
			"Unexpected V1 mismatches",
		);
		const all = focus.flatMap((batch) =>
			explain(batch, left[batch], right[batch]),
		);
		const byArm = (arm) =>
			all
				.filter((change) => change.arm === arm)
				.map(({ batch, key, x, node22, node26, ulps, admission }) => {
					assert.equal(admission, "NO_ACTION");
					return { batch, key, x, node22, node26, ulps };
				});
		changes.push(...byArm("A"));
		assert.equal(changes.length, 5);
		assert.deepEqual(byArm("B"), changes);
		assert.deepEqual(byArm("C"), changes);
		process.exitCode = 1;
	}
	console.log(
		JSON.stringify({
			status: changes.length ? "NUMERIC_MISMATCH" : "MATCH",
			version: oracle.version,
			profile,
			swi: execFileSync("swipl", ["--version"], { encoding: "utf8" }).trim(),
			demoHash: oracle.demoHash,
			baseline,
			target,
			summary: changes.length
				? "15 confidence differences (5 × A/B/C); all NO_ACTION. Inputs, indicators, operations, omissions, books and public projection match V1 on all 144 batches."
				: "All 144 batches match V1.",
			changes,
		}),
	);
}
