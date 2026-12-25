import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { computeRestoreStep } from "../../scripts/paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses } from "../../scripts/paper-stop-collector-fixture.mjs";
import {
	settleReconciliation,
	snapshotDigest,
} from "./reconcile-settlement.mjs";
import { advanceReconciliation } from "./reconcile-step.mjs";
import { openReconciliation } from "./reconcile-store.mjs";

function summarize(snapshot) {
	const { book } = JSON.parse(snapshot);
	const p = book.pockets["SOL-USD"];
	return {
		revision: book.revision,
		closeAt: book.closeAt,
		hash: snapshotDigest(snapshot),
		equity: book.equity,
		totalEquity: Object.values(book.equity).reduce((a, b) => a + b, 0),
		exposure: book.exposure,
		pending: Object.keys(book.pockets).filter((id) => book.pockets[id].pending),
		sol: {
			...p.portfolio,
			fees: p.fees,
			realizedPnl: p.realizedPnl,
			lastTradeAt: p.lastTradeAt,
			lastDailyPnl: p.lastDailyPnl,
		},
	};
}
function transaction(path, id, fn) {
	const db = openReconciliation(path, id);
	try {
		return fn(db);
	} finally {
		db.close();
	}
}
export async function runReconciliationBench(dir) {
	assert.equal(process.versions.node.split(".")[0], "22", "NODE_22_REQUIRED");
	mkdirSync(dir, { mode: 0o700 });
	const path = join(dir, "settlement.sqlite");
	const start = Date.UTC(2026, 11, 23, 12, 1);
	const compute = (revision, prior) =>
		computeRestoreStep(
			revision,
			prior,
			syntheticCollectorResponses(revision, start),
		);
	const base = await compute(12, null);
	const reference = await compute(13, base.snapshot);
	const scenarios = [];
	for (const id of ["control", "crossing"]) {
		const settled = settleReconciliation(id, base.snapshot, reference.snapshot);
		const { event, snapshot } = settled;
		const direct = await advanceReconciliation(id, snapshot);
		assert.equal(
			transaction(path, id, (db) => db.append(event, snapshot)),
			"APPLIED",
		);
		execFileSync(
			process.execPath,
			[join(import.meta.dirname, "reconcile-resume.mjs"), path, id],
			{ timeout: 110000, stdio: "pipe" },
		);
		const resumed = transaction(path, id, (db) => {
			const records = db.read();
			assert.equal(records.length, 2);
			assert.deepEqual(records[0], settled);
			const row = records[1];
			assert.ok(row.snapshot === direct, "RESUME_DIVERGENCE");
			assert.equal(db.append(event, snapshot), "DUPLICATE");
			assert.equal(db.append(row.event, row.snapshot), "DUPLICATE");
			if (id === "crossing")
				assert.equal(db.append(event, reference.snapshot), "CONFLICT");
			assert.deepEqual(db.read(), records);
			return row.snapshot;
		});
		scenarios.push({
			id,
			exit: event.exit,
			broker: event.broker,
			settled: summarize(snapshot),
			resumed: summarize(resumed),
			directMatch: true,
		});
	}
	return {
		protocol: "P2.1n",
		node: process.version,
		base: summarize(base.snapshot),
		scenarios,
	};
}
if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (
		process.argv.length !== 3 ||
		!process.argv[2] ||
		process.argv[2].startsWith("-")
	)
		throw Error("INVALID_COMMAND");
	console.log(
		JSON.stringify(await runReconciliationBench(process.argv[2]), null, 2),
	);
}
