import { describe, expect, it } from "vitest";
import {
	candidate,
	candles,
	compute,
	cycle,
	first,
	flat,
	hash,
	ids,
	l2,
	open,
	owner,
	publish,
	quote,
	result,
	start,
	until,
} from "./paper-stop-autonomous.fixture.js";
import { resolvePaperStopAutonomous as step } from "./paper-stop-autonomous.js";
import { STOP_DAY } from "./paper-stop-day.js";

const one = cycle(start(), open()),
	two = cycle(start(), open(undefined, 2)),
	four = cycle(start(), open(undefined, 4));
describe("P2.1z concurrent reservations and publication", () => {
	it("waits at least 1s on the 5s grid after a new fill and never reads flat", () => {
		expect(one.nextAt).toBe(first + 5000);
		const c = compute(),
			s = step(c, candidate(c));
		expect(step(s, publish(s, open(), first + 4000)).nextAt).toBe(first + 5000);
		expect(step(s, publish(s, open(), first + 4001)).nextAt).toBe(
			first + 10000,
		);
		const f = cycle(start());
		expect(f.nextAt).toBeNull();
		expect(
			step(f, {
				type: "RESERVE_L2",
				owner,
				now: first + 5000,
				slotAt: first + 5000,
			}).status,
		).toBe("failed");
	});
	it("reserves 4 candles and 4 L2 atomically by family before accepting results, one request per shared slot", () => {
		const due = four.closeAt + 60000,
			s = until(four, due),
			c = step(s, candles(s)),
			all = step(c, l2(c));
		expect(c.summary.books).toBe(59 * 4);
		expect(all.inFlight).toHaveLength(8);
		expect(all.summary.shared).toBe(20 * 4);
		expect(step(c, result(c.inFlight[0]!)).code).toBe("INVALID_JOURNAL");
		expect(step(c, l2(c, due + 1)).code).toBe("INVALID_JOURNAL");
		expect(step(all, result(all.inFlight[1]!)).code).toBe("RESULT");
		const l = step(s, l2(s));
		expect(step(l, candles(l)).inFlight).toHaveLength(8);
	});
	it("checks immutable reservation identity and never reuses a sample after the parent changed", () => {
		const r = step(one, l2(one)),
			q = quote(r.inFlight[0]!);
		for (const patch of [
			{ generation: 0 },
			{ owner: "other" },
			{ parentHash: hash(92) },
			{ reservedAt: r.lastAt - 1 },
			{ revision: 0 },
			{ slotAt: r.lastAt + 5000 },
		])
			expect(step(r, { ...q, ...patch }).status).toBe("failed");
		expect(step(step(r, q), q).status).toBe("failed");
		expect(step(r, { ...q, type: "MISS" }).status).toBe("halted");
	});
	it("limits real departure, age and receipt and charges the reserved attempt even on a timeout", () => {
		const r = step(one, l2(one)),
			q = quote(r.inFlight[0]!, false, 2000);
		expect(step(r, { ...q, sentAt: q.slotAt + 500 }).code).toBe("BOOK");
		for (const patch of [
			{ sentAt: q.slotAt + 501 },
			{ bookAt: q.slotAt - 1 },
			{ receivedAt: q.now + 1, now: q.now + 1 },
		]) {
			const v = step(r, { ...q, ...patch });
			expect(v.code).toBe("INCOMPLETE");
			expect(v.summary.books).toBe(1);
		}
		expect(step({ ...one, dailyBooks: 69120 }, l2(one)).code).toBe("BUDGET");
	});
	it("preserves a proven sale when the sibling lacks depth; other in-flight products retain the original generation", () => {
		const r = step(two, l2(two)),
			a = quote(r.inFlight[0]!, true),
			b = quote(r.inFlight[1]!, true),
			sold = step(r, a);
		expect(sold).toMatchObject({
			code: "SOLD",
			bookHash: a.bookHash,
			generation: r.generation + 1,
			summary: { sales: 1 },
		});
		expect(sold.positions[ids[0]]).toBeNull();
		expect(sold.inFlight[0]?.generation).toBe(r.generation);
		expect(step(sold, b).summary.sales).toBe(2);
		const veto = step(sold, { ...quote(r.inFlight[1]!), bid: 99 });
		expect(veto.code).toBe("INSUFFICIENT_DEPTH");
		expect(veto.bookHash).toBe(a.bookHash);
		expect(veto.positions[ids[1]]).toBeTruthy();
		expect(step(veto, b)).toBe(veto);
	});
	it("rejects fills above stop, absent sale books and reused parent digests", () => {
		const r = step(one, l2(one)),
			q = quote(r.inFlight[0]!, true);
		const { bookHash, ...withoutBook } = q;
		expect(step(r, withoutBook).code).toBe("INVALID_SETTLEMENT");
		for (const patch of [
			{ bid: 100 },
			{ bookHash: r.bookHash },
			{ bookHash: q.fillHash! },
		])
			expect(step(r, { ...q, ...patch }).code).toBe("INVALID_SETTLEMENT");
	});
	it("computes from a pre-D corrected parent but uses the original parent for a sale exactly at D", () => {
		const read = step(one, l2(one)),
			early = step(read, quote(read.inFlight[0]!, true));
		expect(early.late).toBeNull();
		expect(compute(early).token?.parentHash).toBe(early.bookHash);
		const before = until(one, one.closeAt),
			r = step(before, l2(before)),
			late = step(r, quote(r.inFlight[0]!, true, 0));
		expect(late.late?.parentHash).toBe(one.bookHash);
		const c = compute(late);
		expect(c.token?.parentHash).toBe(one.bookHash);
		const ready = step(c, candidate(c)),
			e = publish(ready);
		expect(step(ready, { ...e, merged: false }).code).toBe("CONFLICT");
		expect(step(ready, { ...e, positions: open() }).code).toBe("CONFLICT");
		const merged = step(ready, e);
		expect(merged.summary.rejected).toBe(1);
		expect(compute(merged).token?.parentHash).toBe(merged.bookHash);
	});
	it("receives a sale during computation or after delivery, invalidates the candidate effects and keeps the original token", () => {
		const c = compute(one),
			r = step(c, l2(c)),
			q = quote(r.inFlight[0]!, true);
		const delivered = step(r, candidate(r));
		expect(step(delivered, publish(delivered, flat)).status).toBe("failed");
		const late = step(delivered, q);
		expect(late.token).toEqual(c.token);
		expect(step(late, publish(late)).summary.rejected).toBe(1);
		const sold = step(r, q),
			s = step(sold, { ...candidate(sold), deliveredAt: r.lastAt + 20 });
		expect(step(s, publish(s)).code).toBe("PUBLISHED");
	});
	it("preserves grid and last book on a tighter stop and serves equality after atomic replacement", () => {
		const c = compute(one),
			ready = step(c, candidate(c)),
			at = ready.nextAt!,
			p = open(undefined, 1, 100);
		expect(step(ready, l2(ready)).status).toBe("failed");
		const next = step(ready, publish(ready, p, at));
		expect(next.nextAt).toBe(at);
		expect(next.positions[ids[0]]?.lastBookAt).toBe(
			c.positions[ids[0]]?.lastBookAt,
		);
		expect(step(next, l2(next)).inFlight[0]?.generation).toBe(next.generation);
		expect(step(ready, { ...publish(ready, p, at - 1), now: at }).code).toBe(
			"INCOMPLETE",
		);
		expect(step(ready, publish(ready, p, at + 1)).code).toBe("INCOMPLETE");
	});
	it("rejects loosening, shorts, replaced identities and unsupported changes in quantity", () => {
		const c = compute(one),
			s = step(c, candidate(c)),
			p = open();
		for (const patch of [
			{ stop: 98 },
			{ quantity: 2 },
			{ side: "SHORT" },
			{ enteredAt: STOP_DAY.firstClose + 1 },
		]) {
			const positions = {
				...p,
				[ids[0]]: { ...p[ids[0]]!, ...patch },
			} as typeof p;
			expect(step(s, publish(s, positions)).code).toBe("UNSUPPORTED_BOOK");
		}
	});
});
