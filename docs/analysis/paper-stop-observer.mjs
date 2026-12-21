import assert from "node:assert/strict";
import { createPaperStopObserver } from "../../models/dist/index.js";

// Artificial clock and prices. Neither the observer nor this driver owns a feed.
const start = 300000,
	productId = "SOL-USD";
const cases = [
	{
		name: "REBOUND",
		at: (i) => (i === 2 ? 99.9 : 101),
		close: 101,
		baselineStop: true,
	},
	{
		name: "DURABLE_SHORT",
		short: true,
		at: (i) => (i < 4 ? 99 : i < 6 ? 100 : 100.4),
		close: 102,
		baselineStop: true,
	},
	{ name: "QUIET", at: () => 101, close: 101, baselineStop: false },
	{
		name: "MISSING",
		at: (i) => (i === 3 ? null : 101),
		close: 101,
		baselineStop: true,
	},
	{
		name: "SHALLOW",
		at: (i) => (i < 3 ? 101 : 100),
		shallowAt: 3,
		close: 99,
		baselineStop: true,
	},
	{
		name: "QUOTE_ONLY",
		at: (i) => (i === 3 ? 100 : 101),
		close: 101,
		baselineStop: false,
	},
	{
		name: "GAP_THEN_CONTACT",
		at: (i) => (i === 3 ? null : i < 6 ? 101 : 99),
		close: 98,
		baselineStop: true,
	},
];
function sequence(test) {
	return Array.from({ length: 60 }, (_, i) => {
		const requestAt = start + i * 5000,
			price = test.at(i);
		if (price === null) return { type: "MISS", productId, requestAt };
		const bid = test.short ? price - 0.05 : price,
			ask = test.short ? price : price + 0.05;
		const levels = (top, step) => [
			{ price: top, quantity: 1 },
			...(test.shallowAt === i ? [] : [{ price: top + step, quantity: 2 }]),
		];
		return {
			type: "SAMPLE",
			productId,
			requestAt,
			bookAt: requestAt + 20,
			receivedAt: requestAt + 80,
			book: { bids: levels(bid, -0.1), asks: levels(ask, 0.1) },
		};
	});
}
function observe(test, events, cadenceMs) {
	const actor = createPaperStopObserver().start();
	try {
		actor.send({
			type: "START",
			start,
			cadenceMs,
			position: {
				productId,
				side: test.short ? "SHORT" : "LONG",
				quantity: 2,
				stop: 100,
				enteredAt: 0,
				publishedAt: start,
			},
		});
		let attempts = 0;
		for (const event of events) {
			if (!actor.getSnapshot().matches("watching")) break;
			if ((event.requestAt - start) % cadenceMs !== 0) continue;
			attempts++;
			actor.send(event);
		}
		actor.send({
			type: "CLOSE",
			productId,
			closeAt: start + 300000,
			close: test.close,
			baselineStop: test.baselineStop,
		});
		const {
			value,
			context: { observation: r },
		} = actor.getSnapshot();
		assert.equal(value, "ended");
		assert.equal(attempts, r.samples + r.misses);
		if (r.netDelta !== null) {
			assert(test.baselineStop);
			assert.notEqual(r.contact?.vwap, null);
			const sign = test.short ? -1 : 1;
			const base = test.close * (1 - sign * 0.0002);
			assert(
				Math.abs(r.netDelta - 2 * (sign - 0.0006) * (r.contact.vwap - base)) <
					1e-9,
			);
		}
		return {
			attempts,
			baselineStop: test.baselineStop,
			close: test.close,
			...r,
		};
	} finally {
		actor.stop();
	}
}
const results = {};
for (const test of cases) {
	const events = sequence(test);
	results[test.name] = [5000, 15000].map((ms) => observe(test, events, ms));
}
const {
	REBOUND,
	DURABLE_SHORT,
	QUIET,
	MISSING,
	SHALLOW,
	QUOTE_ONLY,
	GAP_THEN_CONTACT,
} = results;
assert.deepEqual(
	REBOUND.map((r) => r.code),
	["OBSERVED", "NO_CONTACT"],
);
assert(REBOUND[0].netDelta < 0);
assert.equal(REBOUND[1].netDelta, null);
assert.deepEqual(
	DURABLE_SHORT.map((r) => r.contact.requestAt - start),
	[20000, 30000],
);
assert(
	DURABLE_SHORT[0].netDelta > DURABLE_SHORT[1].netDelta &&
		DURABLE_SHORT[1].netDelta > 0,
);
assert.deepEqual(
	QUIET.map((r) => r.attempts),
	[60, 20],
);
assert(QUIET.every((r) => r.code === "NO_CONTACT" && r.complete));
assert(MISSING.every((r) => r.code === "INCOMPLETE" && r.misses === 1));
assert(
	SHALLOW.every((r) => r.code === "INSUFFICIENT_DEPTH" && r.netDelta === null),
);
assert(QUOTE_ONLY.every((r) => r.code === "OBSERVED" && r.netDelta === null));
assert(
	GAP_THEN_CONTACT.every(
		(r) => r.code === "OBSERVED" && !r.complete && r.contact.misses === 1,
	),
);
console.log(JSON.stringify({ source: "SYNTHETIC", results }, null, 2));
