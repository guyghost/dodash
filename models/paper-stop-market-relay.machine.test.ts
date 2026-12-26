import { expect, it } from "vitest";
import {
	publish,
	reply,
	reserve,
	result,
	start,
} from "./paper-stop-market-relay.fixture.js";
import {
	initialStopMarketRelay,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";
import { createStopMarketRelayActor } from "./paper-stop-market-relay.machine.js";
import type { StopMarketRelayEvent } from "./paper-stop-market-relay.types.js";
import { hash, T } from "./paper-stop-market-window.fixture.js";

it("actor serves 119 consecutive slots, including 14 under each old parent, then verifies once", () => {
	const actor = createStopMarketRelayActor().start();
	let s = initialStopMarketRelay();
	const slots: number[] = [];
	function send(e: StopMarketRelayEvent) {
		actor.send(JSON.parse(JSON.stringify(e)));
		s = resolveStopMarketRelay(s, e);
		const snap = actor.getSnapshot();
		expect(snap.value).toBe(s.status);
		expect(snap.context.control).toEqual(s);
	}
	function watch(until: number) {
		while (s.nextAt !== null && s.nextAt < until) {
			slots.push(s.nextAt);
			send(reserve(s));
			send(reply(s));
		}
	}
	send(start());
	for (const D of [T + 300000, T + 600000]) {
		watch(D + 60000);
		send({ type: "BEGIN", now: D + 60000, connectorHash: hash });
		watch(D + 63000);
		send(result(s, undefined, D + 63000));
		watch(D + 69264);
		expect(slots.filter((t) => t >= D)).toHaveLength(14);
		send(publish(s, D + 69264));
	}
	expect(slots).toEqual(
		Array.from({ length: 119 }, (_, i) => T + 75000 + i * 5000),
	);
	expect(s).toMatchObject({ status: "verifying", revision: 14, nextAt: null });
	send({ type: "VERIFIED", hash: s.hash, now: s.lastAt });
	expect(s.code).toBe("MATCH");
	send({ type: "STOP", now: s.lastAt });
	expect(s.code).toBe("MATCH");
	actor.stop();
});
