import {
	initialPaperStopCloud,
	nextPaperStopCloudSlot,
	resolvePaperStopCloud,
} from "@dodash/models";
import { expect, it } from "vitest";
import { computeDeliveryStep, deliveryBatches } from "./economy.mjs";
import { summarizeFeed } from "./feed-metrics.mjs";

// V3: independent two-level sweep on the actual C quantity. Only published
// protection and slot time determine prices; exit evidence stays in the ledger.
function observe(steps, cross) {
	const productId = "SOL-USD",
		sessionId = "LOCAL-STOP-SOL-USD";
	let state = initialPaperStopCloud(sessionId, productId);
	for (const step of steps.slice(9)) {
		const publication = step.publications[2];
		state = resolvePaperStopCloud(state, publication);
		if (!publication.position) continue;
		for (
			let slotAt = nextPaperStopCloudSlot(state);
			slotAt !== null && slotAt < publication.publishedAt + 300000;
			slotAt = nextPaperStopCloudSlot(state)
		) {
			const offset = slotAt - publication.publishedAt;
			const bid =
				publication.position.stop +
				(!cross || !offset ? 0.25 : offset === 5000 ? -0.5 : -0.1);
			const slot = {
				sessionId,
				productId,
				slotAt,
				revision: publication.revision,
			};
			state = resolvePaperStopCloud(state, { ...slot, type: "RESERVE" });
			const level = (p, sz) => ({ px: p.toFixed(4), sz, n: 1 });
			state = resolvePaperStopCloud(state, {
				...slot,
				type: "BOOK",
				sentAt: slotAt + 10,
				receivedAt: slotAt + 150,
				raw: {
					coin: "SOL",
					time: slotAt + 50,
					levels: [
						[level(bid, "2"), level(bid - 0.02, "6")],
						[level(bid + 0.01, "8")],
					],
				},
			});
			expect(state.status).toBe("watching");
		}
	}
	return state.closed[0];
}

it("links the real 13-step SOL round trip to full-depth contacts and to a no-contact control", async () => {
	const steps = [];
	for (const batch of deliveryBatches())
		steps.push(await computeDeliveryStep(steps.at(-1)?.book ?? null, batch));
	const closed = observe(steps, true);
	const report = summarizeFeed(steps, closed);
	const q = closed.position.quantity;
	const opened = steps[11].decisions[2],
		exited = steps[12].decisions[2];
	expect(report.paperNet).toBeCloseTo(exited.realizedPnl, 10);
	expect(report.entryPrice).not.toBe(opened.averagePrice);
	expect(report.paired).toMatchObject({ count: 1, contactGapMs: 10000 });
	for (const [track, bid, elapsed] of [
		[report.fast, 164.6896, 5150],
		[report.slow, 165.0896, 15150],
	]) {
		const value = 2 * bid + (q - 2) * (bid - 0.02);
		expect(track.elapsedMs).toBe(elapsed);
		expect(track.contact.vwap).toBeCloseTo(value / q, 10);
		expect(track.depthCost).toBeCloseTo((q - 2) * 0.02, 10);
		expect(track.netDelta).toBeCloseTo(
			value * 0.9994 - (exited.cash - opened.cash),
			10,
		);
	}
	expect(report.paired.difference).toBeCloseTo(-0.4 * q * 0.9994, 10);
	expect(summarizeFeed(steps, observe(steps, false))).toMatchObject({
		fast: { category: "NO_CONTACT", elapsedMs: null },
		slow: { category: "NO_CONTACT" },
		paired: { count: 0, difference: null, contactGapMs: null },
	});
	expect(() => summarizeFeed(steps.slice(1), closed)).toThrow(
		"INVALID_FEED_EVIDENCE",
	);
	expect(() =>
		summarizeFeed(steps, {
			...closed,
			position: { ...closed.position, quantity: q + 1 },
		}),
	).toThrow("INVALID_FEED_EVIDENCE");
	const forged = structuredClone(steps);
	forged[12].decisions[2].settlements[0].fee = 0;
	forged[12].operations[0].settlement.fee = 0;
	expect(() => summarizeFeed(forged, closed)).toThrow("INVALID_FEED_EVIDENCE");
}, 120000);
