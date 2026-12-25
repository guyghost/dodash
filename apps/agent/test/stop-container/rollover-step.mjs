import assert from "node:assert/strict";
import { ABC_PROTOCOL } from "@dodash/models";
import { dayIndicatorInputs } from "../../scripts/paper-stop-day-engine.mjs";
import { applyDayInputs } from "../../scripts/paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { syntheticStopStep } from "./reconcile-step.mjs";

const { products, intervalMs } = ABC_PROTOCOL;
// Advance only the raw synthetic feed here. Financial state comes exclusively from the prior commit.
function batches(previous, end) {
	const result = [];
	for (let revision = previous.revision + 1; revision <= end; revision++) {
		const { batch, history } = syntheticStopStep(previous);
		result.push(batch);
		previous = {
			start: previous.start,
			revision,
			last: batch,
			history,
			book: { closeAt: batch.close },
		};
	}
	return result;
}
export async function* rolloverInputs(previous, end) {
	const grid = batches(previous, end);
	yield* dayIndicatorInputs(grid, previous.revision, previous.book.candles);
}
export async function advanceRollover(source, previous, inputs, parent) {
	const { id, state } = source;
	const { batch, history } = syntheticStopStep(previous);
	const { stepPaperAbcBook } = await loadShadowEngine();
	let step = stepPaperAbcBook;
	if (previous.revision === 16 && id !== "control") {
		const { stepSettledAbcBook } = await import(
			"../../../../packages/backtest/scripts/abc-book.ts"
		);
		step = (input) => stepSettledAbcBook(input, state);
	}
	const { book, decisions, operations, omissions } = await applyDayInputs(
		step,
		previous.book,
		batch,
		inputs,
	);
	assert.deepEqual(omissions, []);
	const { revision } = book;
	const snapshot = JSON.stringify({
		...previous,
		revision,
		book,
		last: batch,
		history,
		decisions,
	});
	return {
		id,
		revision,
		parent,
		hash: snapshotDigest(snapshot),
		snapshot,
		operations,
	};
}
// On this flat path any native trade or pending limit would invalidate the no-operation witness.
// Refuse it instead of filtering the operation or publishing unverified cash.
export function verifyRollover(previous, record) {
	const { snapshot, revision, hash, operations } = record;
	assert.equal(snapshotDigest(snapshot), hash);
	assert.deepEqual(operations, []);
	const next = JSON.parse(snapshot);
	const { book, decisions } = next;
	const { batch, history } = syntheticStopStep(previous);
	assert.deepEqual(next, {
		...previous,
		revision,
		book,
		last: batch,
		history,
		decisions,
	});
	assert.equal(revision, previous.revision + 1);
	assert.equal(book.revision, revision);
	const closeAt = previous.book.closeAt + intervalMs;
	assert.equal(book.closeAt, closeAt);
	assert.equal(decisions.length, products.length);
	assert.deepEqual(book, {
		...previous.book,
		revision,
		closeAt,
		candles: book.candles,
		pockets: book.pockets,
	});
	assert.deepEqual(Object.keys(book.pockets), products);
	assert.deepEqual(Object.keys(book.candles), products);
	const pockets = products.map((productId, i) => {
		const old = previous.book.pockets[productId],
			p = book.pockets[productId],
			row = decisions[i];
		const { dailyRiskWindow, lastDailyPnl, previousIndicators } = p;
		assert.deepEqual(p, {
			...old,
			revision,
			closeAt,
			dailyRiskWindow,
			lastDailyPnl,
			previousIndicators,
			previousMark: { ...old.previousMark, candleClosedAt: closeAt },
		});
		assert.equal(previousIndicators.candleClosedAt, previous.book.closeAt);
		assert.deepEqual(book.candles[productId], [
			...previous.book.candles[productId].slice(1),
			batch.series[i].candles[1],
		]);
		const equity = book.equity[productId],
			exposure = book.exposure[productId];
		assert.equal(row.productId, productId);
		assert.equal(row.closeAt, closeAt);
		assert.equal(row.equity, equity);
		assert.equal(row.dailyPnl, lastDailyPnl);
		assert.equal(row.lastTradeAt, p.lastTradeAt);
		assert.equal(row.reservation, 0);
		const midnight = closeAt % 86400000 === 0;
		assert.deepEqual(
			row.dailyOpening,
			midnight
				? {
						openingEquity: previous.book.equity[productId],
						previousCash: old.portfolio.cash,
						previousQuantity: old.portfolio.positionQuantity,
						previousMark: {
							price: old.previousMark.price,
							candleClosedAt: old.closeAt,
						},
						beforeRiskPnl: 0,
						publishedPnl: 0,
					}
				: undefined,
		);
		return {
			productId,
			revision,
			closeAt,
			equity,
			exposure,
			dailyPnl: lastDailyPnl,
			...dailyRiskWindow,
		};
	});
	return { next, pockets };
}
