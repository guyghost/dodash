import { describe, expect, it } from "vitest";
import type { ParitySettlement } from "./paper-replay-parity.types.js";
import type { PaperStopContinuityTrack as Track } from "./paper-stop-continuity.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import {
	resolvePaperStopHandoffMetrics as handoff,
	resolvePaperStopDayMetrics as resolve,
	type PaperStopDayTrade as Trade,
} from "./paper-stop-day-metrics.js";

const d = grid.intervalMs;
function trade(revision = 1, short = false, duration = 1): Trade {
	const enteredAt = grid.startAt + revision * d;
	function fill(at: number, price: number, fee: number): ParitySettlement {
		return {
			outcome: "FILLED",
			clientOrderId: `id-${at}`,
			price,
			referencePrice: price,
			fee,
			quantity: 2,
			executedAt: at,
			parentClose: at - (at % d),
			reason: null,
			protection: null,
		};
	}
	const position = {
		side: short ? ("SHORT" as const) : ("LONG" as const),
		quantity: 2,
		enteredAt,
		stop: 100,
	};
	return {
		productId: "BTC-USD",
		position,
		entry: fill(enteredAt, short ? 96 : 104, 0.02),
		exit: fill(enteredAt + duration * d + 1, short ? 99 : 97, 0.08),
		fast: quote(enteredAt, 5000, 65000, short ? 102 : 99),
		slow: quote(enteredAt, 15000, 75000, short ? 101 : 98),
	};
}
function quote(
	start: number,
	cadence: number,
	offset: number,
	vwap: number,
	stop = 100,
	latency = 50,
): Track {
	const requestAt = start + offset,
		short = vwap > stop;
	const revision = Math.floor(
		(requestAt - grid.publicationDelayMs - grid.startAt) / d,
	);
	return {
		samples: (offset - 60000) / cadence,
		misses: 0,
		nextAt: null,
		contact: {
			requestAt,
			bookAt: requestAt,
			receivedAt: requestAt + latency,
			roundTripMs: latency,
			ageMs: latency,
			bid: short ? vwap - 1 : vwap,
			ask: short ? vwap : vwap + 1,
			stop,
			revision,
			quantity: 2,
			misses: 0,
			vwap,
			slippageBps: (Math.abs(stop - vwap) / stop) * 10000,
		},
	};
}
const clear = (samples: number): Track => ({
	samples,
	misses: 0,
	nextAt: null,
	contact: null,
});
function accepted(...trades: Trade[]) {
	const result = resolve(trades);
	if (!result.ok) throw Error(result.code);
	return result;
}

describe("P2.1e V3 — signed accounting on the same closed, observed pairs", () => {
	it("separates gross advantages and sacrifices before netting, with real vs simulated fees", () => {
		const a = trade(),
			b = trade(3, true),
			c = { ...trade(5), slow: clear(20) };
		const report = accepted(a, b, c);
		expect(report).toMatchObject({
			closed: 3,
			fast: { PRICED: 3 },
			slow: { PRICED: 2, NO_CONTACT: 1 },
			pairs: { PRICED: { PRICED: 2, NO_CONTACT: 1 } },
			paired: {
				count: 2,
				fast: { better: 1, worse: 1, equal: 0 },
				slow: { better: 1, worse: 1 },
				spread: { better: 1, worse: 1 },
			},
		});
		expect(report.paperNet).toBeCloseTo(-34.3, 10);
		expect(report.entryFees).toBeCloseTo(0.06, 10);
		expect(report.exitFees).toBeCloseTo(0.24, 10);
		const { paired } = report;
		expect(paired.paperNet).toBeCloseTo(-20.2, 10);
		// Reconstruct independent signed exit cash flows for each direction.
		const long = (v: number) => 2 * v * 0.9994 - (2 * 97 - 0.08);
		const short = (v: number) => -2 * v * 1.0006 - (-2 * 99 - 0.08);
		expect(paired.fast.advantage).toBeCloseTo(long(99), 10);
		expect(paired.fast.sacrificed).toBeCloseTo(-short(102), 10);
		expect(paired.fastDelta).toBeCloseTo(long(99) + short(102), 10);
		expect(paired.slowDelta).toBeCloseTo(long(98) + short(101), 10);
		expect(paired.fast.fees).toBeCloseTo((198 + 204) * 0.0006, 10);
		expect(paired.slow.fees).toBeCloseTo((196 + 202) * 0.0006, 10);
		expect(paired.spread.advantage).toBeCloseTo(long(99) - long(98), 10);
		expect(paired.spread.sacrificed).toBeCloseTo(short(101) - short(102), 10);
		expect(paired.difference).toBeCloseTo(-0.0024, 10);
		expect(report.details[2]?.fast.netDelta).toBeNull();
	});
	it("excludes gaps, shallow first contact, incomplete coverage and absent contacts without inventing comparisons", () => {
		const a = trade(),
			b = trade(3),
			c = trade(5),
			e = trade(7);
		const missed = quote(a.position.enteredAt, 5000, 70000, 99);
		const report = accepted(
			{
				...a,
				fast: {
					...missed,
					samples: 1,
					misses: 1,
					contact: { ...missed.contact!, misses: 1 },
				},
			},
			{
				...b,
				slow: {
					...b.slow,
					contact: { ...b.slow.contact!, vwap: null, slippageBps: null },
				},
			},
			{ ...c, fast: clear(60), slow: clear(20) },
			{ ...e, fast: clear(58), slow: clear(20) },
		);
		expect(report.pairs).toMatchObject({
			INCOMPLETE: { PRICED: 1, NO_CONTACT: 1 },
			PRICED: { INSUFFICIENT_DEPTH: 1 },
			NO_CONTACT: { NO_CONTACT: 1 },
		});
		for (const r of [report, accepted()])
			expect(r.paired).toMatchObject({
				count: 0,
				paperNet: null,
				fastDelta: null,
				slowDelta: null,
				difference: null,
				entryFees: null,
				exitFees: null,
				fast: { fees: null, advantage: null, sacrificed: null },
				spread: { advantage: null, sacrificed: null },
			});
	});
	it("attributes the handover after candle close to the prior stop, then renews it", () => {
		const t = trade(1, false, 2),
			start = t.position.enteredAt;
		const fast = quote(start, 5000, d + 5000, 99);
		const slow = quote(start, 15000, d + 75000, 100, 101);
		const renewed = {
			...t,
			position: { ...t.position, stop: 101 },
			fast,
			slow,
		};
		const report = accepted(renewed);
		expect(report.paired.count).toBe(1);
		expect(report.details[0]?.fast.contact).toMatchObject({
			revision: 1,
			stop: 100,
		});
		expect(report.details[0]?.slow.contact).toMatchObject({
			revision: 2,
			stop: 101,
		});
		expect(
			resolve([
				{
					...renewed,
					fast: { ...fast, contact: { ...fast.contact!, revision: 2 } },
				},
			]),
		).toMatchObject({ code: "INVALID_TRACK" });
	});
	it.each([0, 1, 2])(
		"requires receipt strictly before the settlement (+%i ms from close)",
		(latency) => {
			const t = trade(),
				slow = quote(t.position.enteredAt, 15000, d, 98, 100, latency);
			const r = accepted({ ...t, slow });
			expect(r.paired.count).toBe(latency === 0 ? 1 : 0);
			expect(r.details[0]?.slow.category).toBe(
				latency === 0 ? "PRICED" : "AT_OR_AFTER_EXIT",
			);
		},
	);
	it("counts shared equal execution once and truncates the final window at midnight", () => {
		const t = trade(287),
			start = t.position.enteredAt;
		const shared = { ...t, fast: quote(start, 5000, 75000, 98) };
		expect(accepted(shared).paired).toMatchObject({
			count: 1,
			difference: 0,
			spread: { equal: 1 },
		});
		expect(
			accepted({ ...t, fast: clear(47), slow: clear(15) }).pairs.NO_CONTACT
				.NO_CONTACT,
		).toBe(1);
		expect(resolve([{ ...t, slow: quote(start, 15000, d, 98) }])).toMatchObject(
			{ code: "INVALID_TRACK" },
		);
	});
	it("accounts for a passive entry and exit on one candle with no eligible observation", () => {
		const t = trade(3, false, 0);
		t.entry.parentClose -= d;
		const report = accepted({ ...t, fast: clear(0), slow: clear(0) });
		expect(report.paperNet).toBeCloseTo(-14.1, 10);
		expect(report.pairs.NO_CONTACT.NO_CONTACT).toBe(1);
	});
	it("refuses open, partial, mistimed, overlapping, forged and duplicate settlements", () => {
		const t = trade();
		for (const patch of [
			{ outcome: "EXPIRED" as const },
			{ executedAt: null },
			{ quantity: 1 },
			{ executedAt: grid.endAt + 2 },
			{ fee: -1 },
			{ price: NaN },
		])
			expect(resolve([{ ...t, exit: { ...t.exit, ...patch } }])).toMatchObject({
				code: "INVALID_SETTLEMENT",
			});
		expect(resolve([t, t])).toMatchObject({ code: "DUPLICATE" });
		expect(resolve([t, trade(2)])).toMatchObject({
			code: "INVALID_SETTLEMENT",
		});
		expect(
			resolve([{ ...t, entry: { ...t.entry, price: Number.MAX_VALUE } }]),
		).toMatchObject({ code: "NUMERIC_RANGE" });
		for (const patch of [
			{ ageMs: 2001 },
			{ quantity: 0 },
			{ stop: 101 },
			{ slippageBps: 0 },
			{ bid: 101 },
		])
			expect(
				resolve([
					{
						...t,
						fast: { ...t.fast, contact: { ...t.fast.contact!, ...patch } },
					},
				]),
			).toMatchObject({ code: "INVALID_TRACK" });
	});
});

describe("P2.1f V2 — nominal slots, dispatch at +5 ms", () => {
	function transfer(short = false): Trade {
		const t = trade(1, short, 2),
			start = t.position.enteredAt;
		const stop = short ? 99 : 101;
		function track(cadence: number): Track {
			const sample = quote(start, cadence, d + 60000, 100, stop);
			const c = sample.contact!;
			return {
				...sample,
				contact: { ...c, revision: 2, bookAt: c.requestAt + 10, ageMs: 40 },
			};
		}
		return {
			...t,
			position: { ...t.position, stop },
			fast: track(5000),
			slow: track(15000),
		};
	}
	it.each([false, true])(
		"prices a shared transferred contact against the newly published stop (short=%s)",
		(short) => {
			const t = transfer(short);
			const result = handoff([t]);
			if (!result.ok) throw Error(result.code);
			expect(result.paired).toMatchObject({ count: 1, difference: 0 });
			expect(result.paired.fastDelta).toBeCloseTo(
				(short ? -2 : 2) * (100 - t.exit.price!) + 0.08 - 0.12,
				10,
			);
			expect(result.details[0]).toMatchObject({
				fast: {
					samples: 60,
					contact: {
						revision: 2,
						requestAt: t.position.enteredAt + d + 60000,
						roundTripMs: 50,
					},
				},
				slow: { samples: 20 },
			});
			expect(resolve([t])).toEqual({ ok: false, code: "INVALID_TRACK" });
		},
	);
	it("does not re-label an old book, backdate a receipt or inherit the slot on a new position", () => {
		const t = transfer(),
			c = t.fast.contact!;
		for (const patch of [
			{ bookAt: c.requestAt, ageMs: 50 },
			{ revision: 1 },
			{
				receivedAt: c.requestAt + 4,
				roundTripMs: 4,
				bookAt: c.requestAt + 1,
				ageMs: 3,
			},
			{ requestAt: c.requestAt + 5, roundTripMs: 45 },
		]) {
			const contact = { ...c, ...patch };
			expect(
				handoff([
					{ ...t, fast: { ...t.fast, contact }, slow: { ...t.slow, contact } },
				]),
			).toEqual({ ok: false, code: "INVALID_TRACK" });
		}
		const fresh = trade(2);
		expect(
			handoff([{ ...fresh, fast: { ...t.fast, samples: 1 } }]),
		).toMatchObject({ code: "INVALID_TRACK" });
	});
	it("cancels the unsent final slot on both cadences; missing or duplicate counters are not a clean window", () => {
		const t = { ...trade(1, false, 18), fast: clear(1079), slow: clear(359) };
		expect(handoff([t])).toMatchObject({
			pairs: { NO_CONTACT: { NO_CONTACT: 1 } },
			paired: { count: 0, difference: null, fastDelta: null, slowDelta: null },
		});
		expect(resolve([t])).toMatchObject({
			pairs: { INCOMPLETE: { INCOMPLETE: 1 } },
		});
		for (const n of [1078, 1080])
			expect(handoff([{ ...t, fast: clear(n) }])).toMatchObject({
				code: "INVALID_TRACK",
			});
		const last = { ...trade(287), fast: clear(47), slow: clear(15) };
		expect(handoff([last])).toEqual(resolve([last]));
		expect(
			handoff([{ ...trade(), fast: clear(60), slow: clear(20) }]),
		).toMatchObject({ code: "INVALID_TRACK" });
	});
	it("preserves explicit misses and shallow first contacts, never invents a paired delta", () => {
		const t = trade(),
			missed = quote(t.position.enteredAt, 5000, 70000, 99);
		const gap = {
			...missed,
			samples: 1,
			misses: 1,
			contact: { ...missed.contact!, misses: 1 },
		};
		const thin = {
			...t.slow,
			contact: { ...t.slow.contact!, vwap: null, slippageBps: null },
		};
		expect(handoff([{ ...t, fast: gap, slow: thin }])).toMatchObject({
			pairs: { INCOMPLETE: { INSUFFICIENT_DEPTH: 1 } },
			paired: { count: 0, difference: null },
		});
	});
	it("retains the first contact but excludes a shared reading after C settled and before revocation", () => {
		const t = trade();
		const late = quote(t.position.enteredAt, 15000, d, 98);
		const r = handoff([{ ...t, slow: late }]);
		expect(r).toMatchObject({
			pairs: { PRICED: { AT_OR_AFTER_EXIT: 1 } },
			paired: { count: 0, paperNet: null },
		});
		expect(handoff([t])).toEqual(resolve([t]));
	});
});
