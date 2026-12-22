import { describe, expect, it } from "vitest";
import { resolvePaperStopCloud } from "./paper-stop-cloud.js";
import { STOP_DELIVERY } from "./paper-stop-delivery.js";
import {
	initialPaperStopFeed,
	type PaperStopFeedEvent,
	resolvePaperStopFeed,
} from "./paper-stop-feed.js";
import { createPaperStopFeedActor } from "./paper-stop-feed.machine.js";

const productId = "SOL-USD",
	id = { productId, sessionId: `LOCAL-STOP-${productId}` };
const publish = (revision: number) => {
	const closeAt =
		STOP_DELIVERY.firstClose + (revision - 1) * STOP_DELIVERY.intervalMs;
	return {
		...id,
		type: "PUBLISH" as const,
		revision,
		closeAt,
		publishedAt: closeAt + 90000,
		position:
			revision === 12
				? { side: "LONG" as const, stop: 99, quantity: 2, enteredAt: closeAt }
				: null,
	};
};
const reserve = {
	...id,
	type: "RESERVE" as const,
	revision: 12,
	slotAt: publish(12).publishedAt,
};
function replay(events: PaperStopFeedEvent[]) {
	const actor = createPaperStopFeedActor(productId).start();
	let state = initialPaperStopFeed(productId);
	for (const event of events) {
		const prior = state;
		state = resolvePaperStopFeed(state, event);
		actor.send(event);
		const snapshot = actor.getSnapshot();
		expect(snapshot.value).toBe(state.status);
		expect(snapshot.context.feed).toEqual(state);
		if (state.seq !== prior.seq && "sessionId" in event) {
			expect(state.seq).toBe(prior.seq + 1);
			expect(state.cloud).toEqual(resolvePaperStopCloud(prior.cloud, event));
		}
	}
	actor.stop();
	return state;
}
const prefix: PaperStopFeedEvent[] = [
	{ type: "START" },
	publish(10),
	publish(11),
	publish(12),
	reserve,
];
describe("P2.1c V1 — parité acteur, cœur et relais", () => {
	it("rejoue les publications et les lectures intercalées sans séquence locale supplémentaire", () => {
		const events: PaperStopFeedEvent[] = [
			...prefix,
			{ ...reserve, type: "UNAVAILABLE" },
			publish(13),
			{ type: "END" },
		];
		const state = replay(events);
		expect(state).toMatchObject({
			status: "ended",
			seq: 6,
			cloud: { status: "flat", attempts: 1 },
		});
		expect(replay(JSON.parse(JSON.stringify(events)))).toEqual(state);
	});
	it("maintient les veto stables et le RESET hors session", () => {
		const state = replay([
			...prefix,
			{ ...id, type: "RECOVER", now: reserve.slotAt + 1 },
			reserve,
			{ type: "RESET" },
			{ type: "START" },
			{ type: "FAIL" },
		]);
		expect(state).toMatchObject({
			status: "failed",
			code: "SESSION_USED",
			seq: 5,
		});
	});
});
