import { expect, it } from "vitest";
import {
	events,
	ready,
	sealed,
	stopped,
	tick,
} from "./paper-stop-market-clock-remote.fixture.js";
import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "./paper-stop-market-clock-remote.js";
import { createStopMarketClockRemoteActor } from "./paper-stop-market-clock-remote.machine.js";
import type { StopMarketClockRemoteEvent } from "./paper-stop-market-clock-remote.types.js";

it("matches the pure reducer through duplicate ticks, recovery, failed closure and technical completion", () => {
	const paths: readonly (readonly StopMarketClockRemoteEvent[])[] = [
		events,
		[tick, tick, ready, tick, sealed, { type: "RECOVER" }, stopped],
		[tick, ready, sealed, { ...stopped, alarm: true }, stopped],
		[tick, { type: "STOP" }, ready],
		[tick, { type: "FAIL", code: "EXPIRED" }, ready],
	];
	for (const path of paths) {
		const actor = createStopMarketClockRemoteActor().start();
		let s = initialStopMarketClockRemote();
		for (const e of path) {
			actor.send(JSON.parse(JSON.stringify(e)));
			s = resolveStopMarketClockRemote(s, e);
			const snap = actor.getSnapshot();
			expect(snap.value).toBe(s.status);
			expect(snap.context.control).toEqual(s);
		}
		actor.stop();
	}
});
