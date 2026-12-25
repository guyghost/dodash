import assert from "node:assert/strict";
import { ABC_PROTOCOL, STOP_RESUMED_HASH } from "@dodash/models";
import { applyDayInputs } from "../../scripts/paper-stop-day-inputs.mjs";
import { loadShadowEngine } from "../../scripts/paper-stop-shadow-book.mjs";
import { snapshotDigest } from "./reconcile-settlement.mjs";
import { syntheticStopStep } from "./reconcile-step.mjs";

// Full raw snapshots, not hashes of a user-supplied projection.
const hashes = Object.freeze({
	14: STOP_RESUMED_HASH.crossing,
	15: "5e1c0e289fa2aed03e2be2cb4c00a9b36e092103170ae16b5a1a87f1de751af3",
	16: "8d2e79a0e59b45dc13725b8aa0fbceb0bc3d3767a4bb9ed15b868c3371676c2f",
});
export function portfolioProof(raw, revision) {
	if (
		typeof raw !== "string" ||
		raw.length > 1048576 ||
		![14, 15, 16].includes(revision) ||
		snapshotDigest(raw) !== hashes[revision]
	)
		throw Error("INVALID_SNAPSHOT");
	const { book } = JSON.parse(raw);
	assert.equal(book.arm, "C");
	assert.equal(book.revision, revision);
	const pockets = ABC_PROTOCOL.products.map((id) => {
		const p = book.pockets[id];
		const { positionQuantity } = p.portfolio;
		return {
			productId: p.productId,
			revision: p.revision,
			closeAt: p.closeAt,
			positionQuantity,
			enteredAt: p.enteredAt,
			pending: p.pending !== null,
			protection: p.protection
				? {
						productId: id,
						side: p.protection.side,
						quantity: Math.abs(positionQuantity),
						enteredAt: p.protection.enteredAt,
						stop: p.protection.stopLossPrice,
					}
				: null,
		};
	});
	return { hash: hashes[revision], revision, closeAt: book.closeAt, pockets };
}
export async function advancePortfolioStep(snapshot, revision) {
	if (revision !== 15 && revision !== 16) throw Error("INVALID_STEP");
	portfolioProof(snapshot, revision - 1);
	const state = JSON.parse(snapshot);
	const { batch, history } = syntheticStopStep(state);
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	const inputs = await enduranceIndicators(batch, {
		control: { cursor: state.revision },
		books: { A: { candles: state.book.candles } },
	});
	const { book, operations } = await applyDayInputs(
		stepPaperAbcBook,
		state.book,
		batch,
		inputs,
	);
	const raw = JSON.stringify({
		...state,
		revision,
		book,
		last: batch,
		history,
	});
	portfolioProof(raw, revision);
	if (revision === 15) {
		assert.equal(operations.length, 2);
		for (const id of ["ETH-USD", "XRP-USD"]) {
			const order = state.book.pockets[id].pending;
			const p = book.pockets[id];
			const op = operations.find((o) => o.product === id);
			assert.equal(op?.kind, "SETTLEMENT");
			const fill = op.settlement;
			assert.equal(order.side, "BUY");
			assert.equal(order.type, "LIMIT");
			assert.equal(order.productId, id);
			assert.equal(fill.outcome, "FILLED");
			assert.equal(fill.clientOrderId, order.clientOrderId);
			assert.equal(fill.parentClose, state.book.closeAt);
			assert.equal(fill.price, order.limitPrice);
			assert.equal(fill.quantity, order.quantity);
			assert.equal(p.portfolio.positionQuantity, fill.quantity);
			assert.equal(p.pending, null);
			assert.equal(p.protection.side, "LONG");
			assert.equal(p.protection.enteredAt, fill.executedAt);
			assert.equal(p.enteredAt, fill.executedAt);
			assert.ok(p.protection.stopLossPrice > 0);
		}
	} else assert.deepEqual(operations, []);
	return { snapshot: raw, operations };
}
