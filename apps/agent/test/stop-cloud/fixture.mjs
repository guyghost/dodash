import assert from "node:assert/strict";
import {
	initialPaperStopContinuity,
	resolvePaperStopContinuity,
	resolvePaperStopShadow,
} from "@dodash/models";
import { runShadowBook } from "../../scripts/paper-stop-shadow-book.mjs";
import { shadowBookFixture } from "../../scripts/paper-stop-shadow-fixture.mjs";

// Node-only projection. Neither the engine nor its decision rows enter the Worker.
export async function cloudFixture() {
	assert.equal(process.versions.node.split(".")[0], "22", "NODE_22_REQUIRED");
	const windows = shadowBookFixture();
	const rows = await runShadowBook(windows);
	const closeAt = windows.at(-1).close;
	// The publication clock is injected, as in the two-close relay rehearsal.
	const publishedAt = closeAt + 90_000;
	const plan = resolvePaperStopShadow({
		now: closeAt + 60_000,
		publishedAt,
		rows,
	});
	assert.equal(plan.status, "OBSERVE");
	assert.equal(plan.positions.length, 1);
	const { productId, side, quantity, enteredAt, stop } = plan.positions[0];
	assert.equal(productId, "SOL-USD");
	assert.equal(side, "LONG");
	const flat = rows.find((row) => row.productId === "BTC-USD");
	assert.equal(flat?.positionQuantity, 0);
	function publication(productId, position) {
		const event = {
			type: "PUBLISH",
			sessionId: `LOCAL-STOP-${productId}`,
			productId,
			revision: windows.length,
			closeAt,
			publishedAt,
			position,
		};
		const state = resolvePaperStopContinuity(
			initialPaperStopContinuity(productId),
			event,
		);
		assert.equal(state.status, position === null ? "flat" : "watching");
		return event;
	}
	return {
		active: publication(productId, { side, quantity, enteredAt, stop }),
		flat: publication(flat.productId, null),
	};
}
