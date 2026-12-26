import { expect, it } from "vitest";
import { run, stopped } from "./paper-stop-market-clock-cloud.fixture.js";
import {
	initialStopMarketClockCloud,
	resolveStopMarketClockCloud,
} from "./paper-stop-market-clock-cloud.js";
import { createStopMarketClockCloudActor } from "./paper-stop-market-clock-cloud.machine.js";

it("matches the pure reducer through 249 durable ACKs, clock replay and confirmed shutdown", () => {
	const actor = createStopMarketClockCloudActor().start(),
		{ journal, seal } = run();
	let state = initialStopMarketClockCloud(),
		count = 0;
	for (const e of [...journal, seal, stopped]) {
		actor.send(JSON.parse(JSON.stringify(e)));
		state = resolveStopMarketClockCloud(state, e);
		const snap = actor.getSnapshot();
		expect(snap.value).toBe(state.status);
		expect(snap.context.control.code).toBe(state.code);
		if (e.type === "SYNCED") {
			const { type, ...ack } = e;
			expect(snap.context.control.ack).toEqual(ack);
			count++;
		} else expect(snap.context.control.ack).toBeNull();
	}
	expect(count).toBe(249);
	expect(state).toMatchObject({
		status: "ended",
		code: "MATCH",
		seq: 250,
		relay: { code: "MATCH", revision: 14, rejected: true },
	});
	expect(actor.getSnapshot().context.control).toEqual(state);
	actor.stop();
});
