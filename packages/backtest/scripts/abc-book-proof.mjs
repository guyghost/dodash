// V2, local only. Run: node packages/backtest/scripts/paper-abc-economic.mjs --incremental
// The calling harness also compares each full replay to the pinned P1.5 evidence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stats } from "../../../apps/agent/scripts/breakout-stats.mjs";
import { stepPaperAbcBook } from "./abc-book.ts";

export async function proveBook({ input, arm, pass, rows, omitted }) {
	const { products, warmup, candles, snapshots } = input;
	const restored = pass === 2;
	const decisions = [];
	const omissions = [];
	const keys = new Set();
	const states = createHash("sha256");
	let previous = null;
	let peakBytes = 0;
	for (let i = warmup; i < candles[products[0]].length; i++) {
		const batch = (series) =>
			Object.fromEntries(
				products.map((id) => [id, series[id].slice(previous ? i : 0, i + 1)]),
			);
		const result = await stepPaperAbcBook({
			arm,
			previous,
			closedBatch: batch(candles),
			indicators: batch(snapshots),
		});
		assert.notEqual(result, "INVALID", `${arm}:${pass}:${i}`);
		const { next, operations } = result;
		assert.deepStrictEqual(
			result.decisions,
			rows.slice(decisions.length, decisions.length + 4),
		);
		decisions.push(...result.decisions);
		omissions.push(...result.omitted);
		for (const { product, id } of operations) {
			const key = JSON.stringify([arm, product, id]);
			assert(!keys.has(key), `DUPLICATE:${key}`);
			keys.add(key);
		}
		for (const row of result.decisions) {
			const pocket = next.pockets[row.productId];
			for (const key of ["cash", "positionQuantity", "averagePrice"])
				assert.equal(pocket.portfolio[key], row[key]);
			assert.equal(pocket.realizedPnl, row.realizedPnl);
			assert.deepStrictEqual(pocket.protection, row.protection);
			assert.equal(
				pocket.pending?.clientOrderId ?? null,
				row.dueAt === null ? null : row.order.clientOrderId,
			);
			assert.equal(pocket.lastDailyPnl, row.dailyPnl);
			assert.equal(next.equity[row.productId], row.equity);
		}
		const serialized = JSON.stringify(next);
		states.update(serialized).update("\n");
		peakBytes = Math.max(peakBytes, Buffer.byteLength(serialized));
		previous = restored ? JSON.parse(serialized) : next;
	}
	assert.deepStrictEqual(omissions, omitted);
	assert.equal(decisions.length, 19196);
	const pnl = {};
	for (const ids of [products, ...products.map((id) => [id])]) {
		const summary = (trace) =>
			stats(
				input,
				trace.filter((row) => ids.includes(row.productId)),
				ids,
			);
		const actual = summary(decisions);
		assert.deepStrictEqual(actual, summary(rows));
		pnl[ids.length === 1 ? ids[0] : "portfolio"] = actual.pnl;
	}
	const coverage = {
		pending: decisions.filter((r) => r.dueAt !== null).length,
		reserved: decisions.filter((r) => r.reservation > 0).length,
		settled: decisions.filter((r) =>
			r.settlements.some((s) => s.parentClose < r.closeAt),
		).length,
		btc: decisions.filter((r) => r.productId === "BTC-USD").length,
		midnight: decisions.filter(
			(r) => r.dailyOpening && r.closeAt % 86400000 === 0,
		).length,
		rejected: decisions.filter((r) => r.admission === "REJECTED").length,
		stop: decisions.filter(
			(r) => r.signals.length === 0 && r.order?.type === "MARKET",
		).length,
	};
	for (const k of ["pending", "reserved", "settled", "btc", "midnight", "stop"])
		assert(coverage[k] > 0, k);
	return {
		restored,
		checkpoints: previous.revision,
		stateHash: states.digest("hex"),
		operations: keys.size,
		peakBytes,
		pnl,
		coverage,
	};
}
