import { expect, it } from "vitest";
import {
	end,
	first,
	ids,
	prefix,
	publish,
	reserve,
	sample,
	source,
	T,
} from "./paper-stop-market-window.fixture.js";
import {
	initialStopMarketWindow,
	marketWindowDue,
	resolveStopMarketWindow,
} from "./paper-stop-market-window.js";
import { createStopMarketWindowActor } from "./paper-stop-market-window.machine.js";
import type { StopMarketWindowEvent as Event } from "./paper-stop-market-window.types.js";

it("matches the reducer over all 8 candles, 188 protected L2 reservations, both extreme slots and delayed verification", () => {
	const actor = createStopMarketWindowActor().start();
	let s = initialStopMarketWindow();
	function send(event: Event) {
		actor.send(JSON.parse(JSON.stringify(event)));
		s = resolveStopMarketWindow(s, event);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(s.status);
	}
	for (const event of [...prefix, publish(source(ids))]) send(event);
	for (let at = first; at < T + 300000; at += 5000) {
		for (const id of ids) {
			expect(marketWindowDue(s, id, at)).toBe(true);
			send(reserve(id, at));
			expect(marketWindowDue(s, id, at)).toBe(false);
		}
		for (const id of [...ids].reverse()) send(sample(id, at, 100));
	}
	for (const id of ids) expect(marketWindowDue(s, id, T + 300000)).toBe(false);
	for (const event of end(T + 295100)) send(event);
	expect(s).toMatchObject({
		status: "ended",
		code: "MATCH",
		valid: 188,
		l2: 188,
		candles: 8,
		missed: 0,
		firstSlotAt: first,
		exits: [],
		fills: [],
	});
	send({ type: "RESET", now: T + 415000 });
	send({ type: "STOP", now: T + 415000 });
	send({ type: "RESET", now: T + 415000 });
	send({ type: "SEAL", now: T + 415000 });
	actor.stop();
});
