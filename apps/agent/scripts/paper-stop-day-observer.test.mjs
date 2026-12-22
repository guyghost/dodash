import {
	resolvePaperStopDayMetrics,
	resolvePaperStopHandoffMetrics,
	STOP_DAY,
} from "@dodash/models";
import { expect, it } from "vitest";
import {
	createDayObserver,
	createHandoffObserver,
} from "./paper-stop-day-observer.mjs";

const { startAt, intervalMs, products } = STOP_DAY;
function step(revision) {
	const closeAt = startAt + revision * intervalMs;
	return {
		book: { arm: "C", revision, closeAt },
		decisions: products.map((productId) => ({
			productId,
			closeAt,
			settlements: [],
			protection: null,
			positionQuantity: 0,
			lastTradeAt: null,
			averagePrice: 0,
			dueAt: null,
			order: null,
		})),
		operations: [],
		omissions: [],
	};
}
function fill(row, entry) {
	const executedAt = row.closeAt + (entry ? 0 : 1);
	row.lastTradeAt = executedAt;
	row.settlements.push({
		clientOrderId: `${row.productId}:${executedAt}`,
		parentClose: row.closeAt - (entry ? intervalMs : 0),
		outcome: "FILLED",
		reason: null,
		referencePrice: 100,
		price: 100,
		quantity: 2,
		fee: 0,
		executedAt,
		protection: row.protection,
	});
}
function enter(row, side = "LONG") {
	const long = side === "LONG";
	row.positionQuantity = long ? 2 : -2;
	row.averagePrice = 100;
	row.protection = {
		side,
		enteredAt: row.closeAt,
		averagePrice: 100,
		extremePrice: 100,
		stopLossPrice: long ? 95 : 105,
		takeProfitPrice: long ? 110 : 90,
	};
	fill(row, true);
}
function exit(row) {
	fill(row, false);
}

it("V3: a reservation alone is not a position; invalid publications are atomic", () => {
	const watch = createDayObserver();
	const one = step(1);
	const row = one.decisions[0];
	row.order = {
		clientOrderId: "reserved",
		side: "BUY",
		type: "LIMIT",
		quantity: 2,
		limitPrice: 100,
	};
	row.dueAt = row.closeAt + intervalMs;
	expect(watch.push(one)).toEqual({ reads: 0, shared: 0 });
	expect(watch.snapshot()).toMatchObject({
		pending: [{ productId: products[0], order: row.order, dueAt: row.dueAt }],
		open: [],
		trades: [],
	});
	const two = step(2);
	enter(two.decisions[0]);
	enter(two.decisions[1]);
	two.decisions[1].settlements = [];
	expect(() => watch.push(two)).toThrow("INVALID_POSITION");
	expect(() => watch.push(step(3))).toThrow("INVALID_STEP");
	expect(watch.snapshot().pending).toHaveLength(1);
	two.decisions[1] = step(2).decisions[1];
	watch.push(two);
	expect(watch.snapshot()).toMatchObject({
		pending: [],
		open: [{ productId: products[0] }],
	});
	const three = step(3);
	exit(three.decisions[0]);
	three.decisions[0].settlements[0].quantity = 1;
	expect(() => watch.push(three)).toThrow("INVALID_SETTLEMENT");
	expect(watch.snapshot().reads).toBe(0);
});

it("V3: global opening order, one read per useful slot, both sides, gap, rebound, thin depth and renewal", () => {
	const watch = createDayObserver();
	const opening = step(1);
	for (const [i, row] of opening.decisions.entries())
		enter(row, i % 2 ? "SHORT" : "LONG");
	expect(watch.push(opening)).toEqual({ reads: 0, shared: 0 });
	const renewal = step(2);
	renewal.decisions = opening.decisions.map((row) => ({
		...row,
		closeAt: renewal.book.closeAt,
		settlements: [],
		protection: {
			...row.protection,
			stopLossPrice: row.positionQuantity > 0 ? 96 : 104,
		},
	}));
	// SUSTAINED 2/1, REBOUND 20/19, CLEAR 59/19, GAP 3/1. The slot at
	// close+60000 would depart after publication: a miss, not a read.
	expect(watch.push(renewal)).toEqual({ reads: 84, shared: 40 });
	const closing = step(3);
	closing.decisions.forEach(exit);
	closing.decisions[1].settlements.unshift({
		outcome: "CANCELLED",
		reason: "PRIOR_STOP",
	});
	expect(watch.push(closing)).toEqual({ reads: 78, shared: 38 });
	const fourth = step(4);
	enter(fourth.decisions[0]);
	watch.push(fourth);
	const fifth = step(5);
	exit(fifth.decisions[0]);
	expect(watch.push(fifth)).toEqual({ reads: 2, shared: 1 });
	const { trades, open, reads, shared, missing } = watch.snapshot();
	expect({ open, reads, shared, missing }).toEqual({
		open: [],
		reads: 164,
		shared: 79,
		missing: 5,
	});
	const [sustained, rebound, clear, gap, thin] = trades;
	expect(sustained).toMatchObject({
		position: { side: "LONG", stop: 96 },
		entry: opening.decisions[0].settlements[0],
		exit: closing.decisions[0].settlements[0],
		fast: {
			samples: 1,
			nextAt: null,
			contact: {
				revision: 1,
				stop: 95,
				requestAt: opening.book.closeAt + 65000,
			},
		},
		slow: {
			samples: 1,
			nextAt: null,
			contact: { requestAt: opening.book.closeAt + 75000 },
		},
	});
	expect(rebound).toMatchObject({
		position: { side: "SHORT", stop: 104 },
		fast: { contact: { stop: 105 } },
		slow: { samples: 38, misses: 2, contact: null },
	});
	expect(clear.fast).toEqual({
		samples: 118,
		misses: 2,
		nextAt: null,
		contact: null,
	});
	expect(gap.fast.contact.misses).toBe(1);
	expect(thin.fast.contact.vwap).toBeNull();
	expect(thin.slow.contact.vwap).toBeNull();
	expect(resolvePaperStopDayMetrics(trades).ok).toBe(true);
});

it("P2.1f V2: share renewed slots, cancel revoked ones and preserve the injected gap", () => {
	const watch = createHandoffObserver();
	const first = step(1);
	for (const [i, row] of first.decisions.entries())
		enter(row, i % 2 ? "SHORT" : "LONG");
	watch.push(first);
	const second = step(2);
	second.decisions = first.decisions.map((row) => ({
		...row,
		closeAt: second.book.closeAt,
		settlements: [],
		protection: {
			...row.protection,
			stopLossPrice: row.positionQuantity > 0 ? 96 : 104,
		},
	}));
	expect(watch.push(second)).toEqual({ reads: 84, shared: 40 });
	const third = step(3);
	third.decisions.forEach(exit);
	expect(watch.push(third)).toEqual({ reads: 80, shared: 40 });
	const { attempts, boundaries, trades, missing } = watch.snapshot();
	expect(missing).toBe(1);
	expect(boundaries.map((b) => b.action)).toEqual([
		"RENEW",
		"RENEW",
		"CANCEL",
		"CANCEL",
	]);
	const slotAt = second.book.closeAt + 60000;
	expect(attempts.filter((a) => a.slotAt === slotAt)).toMatchObject(
		[104, 96].map((stop) => ({
			revision: 2,
			stop,
			shared: true,
			sentAt: slotAt + 5,
			bookAt: slotAt + 10,
			receivedAt: slotAt + 75,
		})),
	);
	expect(attempts.some((a) => a.slotAt === third.book.closeAt + 60000)).toBe(
		false,
	);
	expect(trades[1].fast.contact.revision).toBe(1);
	expect(resolvePaperStopHandoffMetrics(trades)).toMatchObject({
		ok: true,
		closed: 4,
		paired: { count: 1 },
		fast: { INCOMPLETE: 1, NO_CONTACT: 1 },
		slow: { NO_CONTACT: 2 },
	});
});

it("V3: a passive fill and immediate full exit never expose an unpublished position", () => {
	const watch = createDayObserver();
	const first = step(1);
	const row = first.decisions[0];
	enter(row);
	row.protection = null;
	row.positionQuantity = 0;
	row.averagePrice = 0;
	exit(row);
	expect(watch.push(first)).toEqual({ reads: 0, shared: 0 });
	const { trades, open } = watch.snapshot();
	expect(open).toEqual([]);
	expect(trades).toMatchObject([
		{
			entry: row.settlements[0],
			exit: row.settlements[1],
			fast: { samples: 0, misses: 0, contact: null },
			slow: { samples: 0, misses: 0, contact: null },
		},
	]);
});

it("V2/V3: 288 steps, exclusive midnight cutoff, no forced exit or invented gap", () => {
	const watch = createDayObserver();
	for (let i = 1; i <= 286; i++)
		expect(watch.push(step(i))).toEqual({ reads: 0, shared: 0 });
	const opening = step(287);
	for (const row of opening.decisions.slice(0, 3)) enter(row);
	watch.push(opening);
	const last = step(288);
	last.decisions.slice(0, 3).forEach(exit);
	enter(last.decisions[3]);
	expect(watch.push(last)).toEqual({ reads: 65, shared: 31 });
	const { trades, open, missing } = watch.snapshot();
	expect(missing).toBe(0);
	expect(trades[2]).toMatchObject({
		fast: { samples: 47, misses: 0, nextAt: null },
		slow: { samples: 15, misses: 0, nextAt: null },
	});
	expect(open).toMatchObject([
		{
			productId: products[3],
			fast: { samples: 0, nextAt: null },
			slow: { samples: 0, nextAt: null },
		},
	]);
	expect(resolvePaperStopDayMetrics(trades).ok).toBe(true);
	expect(() => watch.push(step(289))).toThrow("INVALID_STEP");
});
