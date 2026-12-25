import assert from "node:assert/strict";
import { ABC_PROTOCOL } from "@dodash/models";
import { applyDayInputs } from "../../scripts/paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { depthBatch } from "./depth-fixture.mjs";

// Check the economic rows against the actual pocket/ledger after each product.
// A native passive sale on an unsold pocket is not a second stop.
export function verifyDepthStep(previous, result) {
	const { book, decisions, operations, omissions } = result;
	const { products, intervalMs } = ABC_PROTOCOL;
	assert.equal(book.revision, previous.revision + 1);
	assert.equal(book.closeAt, previous.closeAt + intervalMs);
	assert.deepEqual(omissions, []);
	assert.equal(decisions.length, products.length);
	const exposure = { ...previous.exposure };
	for (const [index, id] of products.entries()) {
		const p = book.pockets[id],
			old = previous.pockets[id],
			row = decisions[index];
		const { cash, positionQuantity, averagePrice } = p.portfolio;
		const mark = book.candles[id].at(-1).close;
		assert.equal(p.productId, id);
		assert.equal(row.productId, id);
		assert.equal(row.closeAt, book.closeAt);
		assert.equal(row.lastTradeAt, p.lastTradeAt);
		assert.equal(row.dailyPnl, p.lastDailyPnl);
		assert.equal(row.equity, book.equity[id]);
		assert.equal(row.equity, cash + positionQuantity * mark);
		assert.equal(row.realizedPnl, p.realizedPnl);
		assert.deepEqual(row.protection, p.protection);
		assert.deepEqual(p.dailyRiskWindow, old.dailyRiskWindow);
		const ops = operations.filter((op) => op.product === id);
		const settled = ops
			.filter((op) => op.kind === "SETTLEMENT")
			.map((op) => op.settlement);
		assert.deepEqual(settled, row.settlements);
		const fills = settled.filter((s) => s.outcome === "FILLED");
		assert.equal(
			p.fees,
			fills.reduce((sum, f) => sum + f.fee, old.fees),
		);
		if (!fills.length) {
			assert.deepEqual(p.portfolio, old.portfolio);
			assert.equal(p.realizedPnl, old.realizedPnl);
			assert.equal(p.lastTradeAt, old.lastTradeAt);
		}
		if (!positionQuantity) {
			assert.equal(averagePrice, 0);
			assert.equal(p.protection, null);
		}
		assert.equal(
			book.exposure[id],
			Math.abs(positionQuantity) * mark + row.reservation,
		);
		exposure[id] = book.exposure[id];
		assert.equal(
			row.grossExposure,
			products.reduce((sum, key) => sum + exposure[key], 0),
		);
	}
}
export async function depthStep(original, settled, proof, trialId) {
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	const batch = depthBatch(original, trialId);
	const inputs = await enduranceIndicators(batch, {
		control: { cursor: original.revision },
		books: { A: { candles: original.candles } },
	});
	let step = stepPaperAbcBook;
	if (proof) {
		const { stepDepthSettledAbcBook } = await import(
			"../../../../packages/backtest/scripts/abc-book.ts"
		);
		step = (input) => stepDepthSettledAbcBook(input, proof);
	}
	const payload = await applyDayInputs(step, original, batch, inputs);
	verifyDepthStep(settled, payload);
	return payload;
}
