import { expect, it } from "vitest";
import { last, trace, when } from "./paper-stop-market-clock.fixture.js";
import {
	initialStopMarketClock,
	resolveStopMarketClock,
} from "./paper-stop-market-clock.js";
import { createStopMarketClockActor } from "./paper-stop-market-clock.machine.js";
import {
	initialStopMarketRelay,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";

it("replays 120 serialized slots, two publications and one concurrent sale through both actors and durable relay events", () => {
	const { events, state } = trace(),
		actor = createStopMarketClockActor().start();
	let expected = initialStopMarketClock(),
		relay = initialStopMarketRelay();
	for (const event of events) {
		const copy = JSON.parse(JSON.stringify(event));
		actor.send(copy);
		expected = resolveStopMarketClock(expected, event);
		if (event.type === "ARM" || event.type === "COMMIT")
			relay = resolveStopMarketRelay(relay, event.event);
		const snap = actor.getSnapshot();
		expect(snap.value).toBe(expected.status);
		expect(snap.context.control.code).toBe(expected.code);
		expect(snap.context.control.action).toBe(expected.action);
	}
	expect(state).toMatchObject({
		status: "ended",
		code: "PASS",
		observations: 120,
		publications: 2,
		saleAt: last + 100,
		relay: { code: "MATCH", rejected: true },
	});
	expect(state.relay).toEqual(relay);
	expect(actor.getSnapshot().context.control).toEqual(state);
	actor.send({ type: "RESET", ...when(state.lastAt) });
	expect(actor.getSnapshot().value).toBe("idle");
	actor.stop();
});
