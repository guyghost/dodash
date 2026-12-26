import { expect, it } from "vitest";
import {
	checkpointTick,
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

it.each([tick, checkpointTick])(
	"matches the pure reducer through duplicate ticks, recovery, failed closure and completion for $mode",
	(start) => {
		const profile = start === tick ? undefined : checkpointTick.mode;
		const paths: readonly (readonly StopMarketClockRemoteEvent[])[] = [
			[start, ready, sealed, stopped],
			[start === tick ? checkpointTick : tick, ready],
			[start, ready, { type: "STOP" }, sealed, stopped],
			[start, ready, sealed, { type: "HALT" }, stopped],
			[start, tick, ready, tick, sealed, { type: "RECOVER" }, stopped],
			[start, ready, sealed, { ...stopped, alarm: true }, stopped],
			[start, { type: "STOP" }, ready],
			[start, { type: "FAIL", code: "EXPIRED" }, ready],
		];
		for (const path of paths) {
			const actor = createStopMarketClockRemoteActor(profile).start();
			let s = initialStopMarketClockRemote();
			for (const e of path) {
				actor.send(JSON.parse(JSON.stringify(e)));
				s = resolveStopMarketClockRemote(s, e, profile);
				const snap = actor.getSnapshot();
				expect(snap.value).toBe(s.status);
				expect(snap.context.control).toEqual(s);
			}
			actor.stop();
		}
	},
);
