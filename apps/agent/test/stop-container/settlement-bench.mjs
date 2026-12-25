import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { buildSettlementRecord, settlementIds } from "./settlement-engine.mjs";
import { readSettlementSource } from "./settlement-source.mjs";
import { openStopSettlement } from "./settlement-store.mjs";

function runSettlementBench(input, out) {
	const source = readSettlementSource(input);
	const records = settlementIds.map((id) => buildSettlementRecord(source, id));
	mkdirSync(out, { mode: 0o700 });
	const path = join(out, "settlement.sqlite");
	const writer = openStopSettlement(path);
	try {
		for (const r of records) assert.equal(writer.append(r), "APPLIED");
	} finally {
		writer.close();
	}
	const reader = openStopSettlement(path),
		scenarios = {};
	try {
		for (const r of records) {
			assert.equal(reader.append(r), "DUPLICATE");
			assert.equal(reader.append({ ...r, snapshot: r.raw15 }), "CONFLICT");
			const saved = reader.read(r.id);
			assert.deepEqual(saved, r);
			const { status, code, totals, fills, risk } = saved.state;
			scenarios[r.id] = {
				status,
				code,
				totals,
				fills,
				risk,
				hash: snapshotDigest(saved.snapshot),
			};
		}
	} finally {
		reader.close();
	}
	const { passive } = records.find((r) => r.id === "both");
	return {
		scenarios,
		variants: Object.fromEntries(
			Object.entries(passive).map(
				([id, { decision, reserved, released, headroom, risk }]) => [
					id,
					{ decision, reserved, released, headroom, risk },
				],
			),
		),
	};
}
assert.equal(
	process.argv.length,
	4,
	"expected P2.1p directory and new output directory",
);
console.log(
	JSON.stringify(runSettlementBench(...process.argv.slice(2)), null, 2),
);
