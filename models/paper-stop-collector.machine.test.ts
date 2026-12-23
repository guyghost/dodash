import { expect, it } from "vitest";
import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import {
	initialPaperStopCollector,
	resolvePaperStopCollector,
} from "./paper-stop-collector.js";
import { createPaperStopCollector } from "./paper-stop-collector.machine.js";
import type { PaperStopCollectorEvent } from "./paper-stop-collector.types.js";

it("P2.1i — parité acteur/cœur aux plafonds de huit bougies et 48 lectures", () => {
	const actor = createPaperStopCollector().start();
	let s = initialPaperStopCollector();
	const send = (event: PaperStopCollectorEvent) => {
		actor.send(event);
		s = resolvePaperStopCollector(s, event);
		expect(actor.getSnapshot().value).toBe(s.status);
		expect(actor.getSnapshot().context.control).toEqual(s);
	};
	const T = Date.UTC(2026, 11, 23, 12),
		{ products } = ABC_CONTINUOUS;
	send({ type: "START", now: T + 60000 });
	function publish(revision: 12 | 13, now: number) {
		for (const type of ["RESERVE_CANDLE", "RESULT_CANDLE"] as const)
			for (const productId of products)
				send({ type, revision, productId, now });
		send({
			type: "PUBLISH",
			revision,
			now,
			positions: Object.fromEntries(
				products.map((id) => [
					id,
					{ side: "LONG" as const, stop: 1, quantity: 1, enteredAt: T },
				]),
			),
			fingerprint: "1".repeat(64),
		});
	}
	publish(12, T + 60000);
	for (let slotAt = T + 350000; slotAt < T + 410000; slotAt += 5000) {
		if (slotAt === T + 360000) publish(13, slotAt);
		const revision = slotAt < T + 360000 ? 12 : 13;
		for (const productId of products)
			send({ type: "RESERVE_L2", revision, slotAt, productId, now: slotAt });
		for (const productId of products)
			send({
				type: "BOOK",
				revision,
				slotAt,
				productId,
				now: slotAt + 1,
				bookAt: slotAt,
				bid: 2,
				ask: 3,
			});
	}
	send({ type: "END", now: T + 410000 });
	expect(s.status).toBe("ended");
	expect(s.totals).toEqual({
		candles: 8,
		reads: 48,
		shared: 16,
		books: 48,
		missed: 0,
		discarded: 0,
	});
	actor.stop();
});
