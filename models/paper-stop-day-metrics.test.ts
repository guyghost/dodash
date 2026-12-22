import { describe, expect, it } from "vitest";
import type { ParitySettlement } from "./paper-replay-parity.types.js";
import type { PaperStopContinuityTrack as Track } from "./paper-stop-continuity.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import {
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
