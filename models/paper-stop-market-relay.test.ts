import { describe, expect, it } from "vitest";
import { eth, xrp } from "./paper-stop-depth-settlement.fixture.js";
import {
	begin,
	beginAt,
	closure,
	D,
	native,
	publish,
	reply,
	reserve,
	result,
	start,
	until,
} from "./paper-stop-market-relay.fixture.js";
import {
	initialStopMarketRelay as init,
	marketRelayPublication,
	resolveStopMarketRelay as step,
} from "./paper-stop-market-relay.js";
import { source, T } from "./paper-stop-market-window.fixture.js";

const initial = () => step(init(), start());
const sold = (s: ReturnType<typeof initial>) =>
	step(step(s, reserve(s)), reply(s, true));
describe("P2.1v continuous market relay", () => {
	it("pins source time, configuration and source proof; derives zero or one position from C", () => {
		const e = start();
		expect(step(init(), { ...e, now: e.now + 1 }).code).toBe("INVALID_TIME");
		expect(step(init(), { ...e, sourceHash: "bad" }).code).toBe(
			"INVALID_SOURCE",
		);
		expect(step(init(), start(native(12, source([eth, xrp])))).code).toBe(
			"UNSUPPORTED_BOOK",
		);
		const bad = native(12);
		bad.book.pockets[eth]!.protection!.stopLossPrice = -1;
		expect(step(init(), start(bad)).code).toBe("INVALID_BOOK");
		const flat = step(init(), start(native(12, source())));
		expect(flat.nextAt).toBeNull();
		expect(step(flat, reserve(initial())).status).toBe("failed");
		const s = begin(flat);
		const r = step(s, result(s, native(13, source())));
		expect(step(r, publish(r))).toMatchObject({ revision: 13, nextAt: null });
	});
	it("checks reservation identity, time, uniqueness and causal response", () => {
		const s = initial(),
			r = reserve(s),
			p = step(s, r),
			q = reply(p);
		for (const patch of [
			{ productId: xrp },
			{ parentHash: "wrong" },
			{ generation: 2 },
			{ revision: 13 },
			{ enteredAt: T + 1 },
			{ slotAt: r.slotAt - 5000 },
		]) {
			expect(step(s, { ...r, ...patch }).status).toBe("failed");
			expect(step(p, { ...q, ...patch }).status).toBe("failed");
		}
		expect(step(s, q).status).toBe("failed");
		expect(step(p, r).status).toBe("failed");
		expect(step(p, { ...q, receivedAt: q.now + 1 }).code).toBe("INVALID_TIME");
		expect(step(s, { ...r, now: T }).code).toBe("INVALID_TIME");
	});
	it("consumes gaps, explicit misses, malformed and stale frames without a replacement", () => {
		const s = initial(),
			r = reserve(s),
			a = step(s, r),
			q = reply(a);
		for (const veto of [
			step(s, { ...r, slotAt: r.slotAt + 5000, now: r.now + 5000 }),
			step(a, { ...r, type: "MISS" }),
			step(a, { ...q, raw: null }),
			step(a, { ...q, raw: { ...q.raw, time: T + 73204 } }),
			step(s, { ...r, now: r.now + 501 }),
			step(a, { ...q, receivedAt: r.now + 2001, now: r.now + 2001 }),
		]) {
			expect(veto.code).toBe("INCOMPLETE");
			expect(step(veto, r)).toBe(veto);
		}
	});
	it("retains the parent at insufficient depth and rejects missing or substituted fills", () => {
		const a = initial(),
			s = step(a, reserve(a));
		const shallow = step(s, reply(s, true, 0.5));
		expect(shallow).toMatchObject({
			code: "INSUFFICIENT_DEPTH",
			fill: null,
			nextAt: null,
		});
		expect(shallow.book).toBe(a.book);
		const q = reply(s, true);
		for (const fill of [
			null,
			{ ...q.fill!, fee: 0 },
			{ ...q.fill!, lastTradeAt: q.now + 1 },
		])
			expect(step(s, { ...q, fill }).code).toBe("INVALID_SETTLEMENT");
	});
	it("publishes at slot equality before reservation, preserves book clock and rejects redating", () => {
		const c = begin(initial()),
			ready = step(c, result(c)),
			s = step(ready, publish(ready));
		expect(s.revision).toBe(13);
		expect(s.nextAt).toBe(beginAt);
		expect(s.observer?.lastBookAt).toBe(c.observer?.lastBookAt);
		expect(s.generation).toBe(2);
		expect(step(s, reserve(c)).status).toBe("failed");
		const r = step(s, reserve(s)),
			q = reply(r);
		expect(step(r, { ...q, raw: { ...q.raw, time: beginAt - 1 } }).code).toBe(
			"INCOMPLETE",
		);
	});
	it("does not transfer a pending response even if RESULT arrives while blocked", () => {
		const c = begin(initial()),
			p = step(c, reserve(c)),
			ready = step(p, result(p));
		expect(step(ready, publish(ready)).code).toBe("INVALID_SEQUENCE");
		const clear = step(ready, reply(p));
		const s = step(clear, publish(clear));
		expect(s.nextAt).toBe(beginAt + 5000);
		expect(s.observer?.lastBookAt).toBe(beginAt + 50);
	});
	it("keeps the original token but rejects replacement, reuse, foreign rolling history and wrong deadline", () => {
		const c = begin(initial()),
			e = result(c),
			r = step(c, e);
		expect(step(c, { ...e, token: { ...e.token, generation: 4 } }).status).toBe(
			"failed",
		);
		expect(step(r, e).status).toBe("failed");
		expect(
			step(r, { ...publish(r), token: { ...e.token, sessionId: "other" } })
				.status,
		).toBe("failed");
		const different = native(13);
		different.book.candles[eth]![0]!.close++;
		expect(step(c, result(c, different)).code).toBe("INVALID_STEP");
		const malformed = native(13);
		malformed.book.candles[eth]!.at(-1)!.low = 101;
		expect(step(c, result(c, malformed)).code).toBe("INVALID_STEP");
		expect(step(r, publish(r, D + 110000)).code).toBe("EXPIRED");
		expect(step(r, publish(r, beginAt + 1)).code).toBe("INCOMPLETE");
	});
	it("accepts a complete native revocation and no subsequent observation", () => {
		const c = begin(initial()),
			r = step(c, result(c, closure())),
			s = step(r, publish(r));
		expect(s).toMatchObject({
			revision: 13,
			fill: null,
			nextAt: null,
			observer: null,
		});
	});
	it("refuses loose stops, changed entry and non-neutral pockets after sale", () => {
		const c = begin(initial());
		for (const patch of [{ stopLossPrice: 97 }, { enteredAt: T - 1 }]) {
			const old = source([eth]),
				p = old.pockets[eth]!;
			const candidate = native(13, {
				...old,
				pockets: {
					...old.pockets,
					[eth]: {
						...p,
						enteredAt: patch.enteredAt ?? T,
						protection: { ...p.protection!, ...patch },
					},
				},
			});
			const r = step(c, result(c, candidate));
			expect(marketRelayPublication(r)).toBeNull();
			expect(step(r, publish(r)).code).toBe("CONFLICT");
		}
		const sale = sold(c),
			b = source([eth]),
			p = b.pockets[xrp]!;
		const candidate = native(13, {
			...b,
			pockets: { ...b.pockets, [xrp]: { ...p, fees: 1 } },
		});
		const r = step(sale, result(sale, candidate));
		const veto = step(r, publish(r));
		expect(veto.code).toBe("CONFLICT");
		expect(veto.fill).toEqual(sale.fill);
		expect(veto.revision).toBe(12);
	});
	it("requires a pre-close sale to be reflected by the native step, never by a stale held position", () => {
		const s = begin(sold(initial())),
			stale = step(s, result(s));
		expect(marketRelayPublication(stale)).toBeNull();
		const ready = step(s, result(s, native(13, s.settledBook!)));
		expect(step(ready, publish(ready))).toMatchObject({
			status: "watching",
			revision: 13,
			rejected: false,
			nextAt: null,
		});
	});
	it("reconstructs from the actual sale at D, during calculation and after a computed full closure", () => {
		for (const scenario of ["at-close", "during", "ready"]) {
			let c =
				scenario === "at-close"
					? begin(sold(until(initial(), D)))
					: begin(initial());
			const token = c.token;
			if (scenario === "during") c = sold(c);
			let r = step(c, result(c, scenario === "ready" ? closure() : native(13)));
			if (scenario === "ready") r = sold(r);
			expect(r.token).toEqual(token);
			expect(r.rejected).toBe(true);
			expect(step(r, { ...publish(r), book: r.candidate!.book }).code).toBe(
				"INVALID_SETTLEMENT",
			);
			const published = step(r, publish(r));
			expect(published.revision).toBe(13);
			expect(published.book?.pockets[eth]).toMatchObject({
				lastTradeAt: r.fill!.lastTradeAt,
				fees: r.fill!.fees,
				portfolio: { cash: r.fill!.cash, positionQuantity: 0 },
				protection: null,
				previousIndicators: { candleClosedAt: D - 300000 },
			});
		}
	});
	it("requires BEGIN first at equality and no old unresolved reservation", () => {
		const due = until(initial(), beginAt),
			event = { type: "BEGIN", connectorHash: due.hash, now: beginAt } as const;
		expect(step(due, reserve(due)).code).toBe("INVALID_SEQUENCE");
		expect(step(due, { ...event, now: beginAt + 1 }).code).toBe("EXPIRED");
		const prior = until(initial(), beginAt - 5000);
		expect(step(step(prior, reserve(prior)), event).code).toBe(
			"INVALID_SEQUENCE",
		);
		const c = step(due, event);
		expect(step(c, reserve(c)).code).toBe("RESERVED");
	});
	it("reconstructs a terminal sale from revision 13 and never authorizes 15", () => {
		const c = begin(initial()),
			ready = step(c, result(c)),
			published = step(ready, publish(ready));
		const last = begin(published),
			sale = sold(last),
			r = step(sale, result(sale)),
			final = step(r, publish(r));
		expect(final).toMatchObject({
			status: "verifying",
			revision: 14,
			rejected: true,
			nextAt: null,
			settledBook: { revision: 13 },
		});
		expect(final.book?.pockets[eth]?.lastTradeAt).toBe(sale.fill?.lastTradeAt);
		expect(
			step(final, {
				type: "BEGIN",
				now: final.closeAt + 360000,
				connectorHash: final.hash,
			}).code,
		).toBe("INVALID_SEQUENCE");
		expect(
			step(final, { type: "VERIFIED", now: final.lastAt, hash: "f".repeat(64) })
				.code,
		).toBe("MISMATCH");
	});
	it("recovery distinguishes unresolved effects and durable results; stop and failures are terminal", () => {
		const s = initial(),
			c = begin(s),
			ready = step(c, result(c));
		for (const pending of [step(s, reserve(s)), c])
			expect(step(pending, { type: "RECOVER", now: pending.lastAt }).code).toBe(
				"UNCERTAIN",
			);
		for (const safe of [sold(s), ready, step(ready, publish(ready))])
			expect(step(safe, { type: "RECOVER", now: safe.lastAt })).toEqual(safe);
		const stop = step(s, { type: "STOP", now: s.lastAt });
		expect(step(stop, reserve(s))).toBe(stop);
		expect(step(stop, { type: "RESET", now: s.lastAt })).toEqual(init());
	});
});
