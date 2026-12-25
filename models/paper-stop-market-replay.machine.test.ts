import { expect, it } from "vitest";
import {
	book,
	long,
	parity,
	prefix,
	products,
	publication,
	slot,
} from "./paper-stop-market-replay.fixture.js";
import {
	initialStopMarketReplay,
	marketReplayDue,
	resolveStopMarketReplay,
} from "./paper-stop-market-replay.js";
import { createStopMarketReplayActor } from "./paper-stop-market-replay.machine.js";
import type { StopMarketReplayEvent as Event } from "./paper-stop-market-replay.types.js";

it("V1 — l’acteur admet au plus quatre bougies et 48 lectures en douze lots, puis fige le verdict", () => {
	const actor = createStopMarketReplayActor().start();
	let s = initialStopMarketReplay();
	function send(e: Event) {
		actor.send(e);
		s = resolveStopMarketReplay(s, e);
		const snap = actor.getSnapshot();
		expect(snap.context.control).toEqual(s);
		expect(snap.value).toBe(s.status);
	}
	prefix.forEach(send);
	send({
		...publication,
		positions: Object.fromEntries(products.map((id) => [id, long])),
	});
	for (let i = 0; i < 12; i++) {
		const batch = products.map((id) => book(id, slot + i * 5000));
		for (const [reserve] of batch) {
			expect(marketReplayDue(s, reserve.productId, reserve.slotAt)).toBe(true);
			send(reserve);
		}
		for (const [, result] of batch.reverse()) send(result);
	}
	const now = slot + 60000;
	expect(products.some((id) => marketReplayDue(s, id, now))).toBe(false);
	expect(s).toMatchObject({
		candles: 4,
		l2: 48,
		valid: 48,
		missed: 0,
		contacts: {},
		inFlight: [],
	});
	expect(resolveStopMarketReplay(s, book(products[0], now)[0]).status).toBe(
		"failed",
	);
	send({ type: "OBSERVATION_ENDED", now });
	send({ ...parity, now });
	send({ type: "STOP", now });
	expect(s).toMatchObject({
		status: "ended",
		code: "MATCH",
		coverage: "COMPLETE",
	});
	actor.stop();
});
it("V1 — une reprise de l’acteur pendant une réservation ne réémet rien", () => {
	const actor = createStopMarketReplayActor().start();
	actor.send(prefix[0]!);
	actor.send(prefix[1]!);
	actor.send({ type: "RECOVER", now: slot });
	actor.send(prefix[0]!);
	expect(actor.getSnapshot().context.control).toMatchObject({
		status: "halted",
		code: "LOST",
		candles: 1,
	});
	actor.stop();
});
