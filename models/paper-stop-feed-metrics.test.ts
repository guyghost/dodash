import { describe, expect, it } from "vitest";
import {
	type PaperStopFeedEvidence,
	resolvePaperStopFeedMetrics as resolve,
} from "./paper-stop-feed-metrics.js";

const enteredAt = Date.UTC(2027, 1, 2, 0, 10),
	publishedAt = enteredAt + 90000;
const exitedAt = enteredAt + 300001;
function evidence(side: "LONG" | "SHORT" = "LONG") {
	const long = side === "LONG";
	function track(offset: number, depth: number) {
		const requestAt = publishedAt + offset,
			bid = long ? 99 : 100,
			ask = bid + 1;
		const vwap = long ? bid - depth : ask + depth;
		return {
			samples: 2,
			misses: 0,
			nextAt: null,
			contact: {
				requestAt,
				bookAt: requestAt + 10,
				receivedAt: requestAt + 30,
				ageMs: 20,
				roundTripMs: 30,
				bid,
				ask,
				vwap,
				quantity: 2,
				misses: 0,
				slippageBps: (1 + depth) * 100,
				stop: 100,
				revision: 12,
			},
		};
	}
	return {
		publishedAt,
		entry: {
			outcome: "FILLED",
			clientOrderId: "in",
			price: 100,
			quantity: 2,
			fee: 0.02,
			executedAt: enteredAt,
		},
		exit: {
			outcome: "FILLED",
			clientOrderId: "out",
			price: long ? 97 : 103,
			quantity: 2,
			fee: 0.13,
			executedAt: exitedAt,
		},
		closed: {
			position: { quantity: 2, enteredAt, stop: 100, side },
			attempts: 3,
			sharedAttempts: 2,
			fast: track(5000, 0.5),
			slow: track(15000, 0.25),
		},
	} satisfies PaperStopFeedEvidence;
}
describe("P2.1c V1 — passive comparison against the C fills", () => {
	it.each(["LONG", "SHORT"] as const)(
		"orients full-depth costs and charges each fee once: %s",
		(side) => {
			const report = resolve(evidence(side));
			if (!report.ok) throw Error(report.code);
			const long = side === "LONG";
			expect(report.paperNet).toBeCloseTo(-6.15, 10);
			expect(report.fast).toMatchObject({
				category: "PRICED",
				elapsedMs: 5030,
				depthCost: 1,
				stopGap: 3,
				slippageBps: 150,
			});
			expect(report.fast.depthCostBps).toBeCloseTo(
				5000 / (long ? 99 : 101),
				10,
			);
			expect(report.fast.fee).toBeCloseTo((long ? 197 : 203) * 0.0006, 10);
			expect(report.paired).toMatchObject({ count: 1, contactGapMs: 10000 });
			expect(report.paired.fastDelta).toBeCloseTo(
				3.13 - (long ? 197 : 203) * 0.0006,
				10,
			);
			expect(report.paired.slowDelta).toBeCloseTo(
				3.63 - (long ? 197.5 : 202.5) * 0.0006,
				10,
			);
			expect(report.paired.difference).toBeCloseTo(
				long ? -0.4997 : -0.5003,
				10,
			);
		},
	);
	it("excludes a missed frame, incomplete coverage, no contact, or insufficient depth without imputing a zero", () => {
		const input = evidence(),
			{ fast } = input.closed;
		for (const [category, track] of [
			[
				"INCOMPLETE",
				{
					...fast,
					samples: 1,
					misses: 1,
					contact: { ...fast.contact, misses: 1 },
				},
			],
			["INCOMPLETE", { ...fast, samples: 1 }],
			["NO_CONTACT", { ...fast, samples: 60, contact: null }],
			[
				"INSUFFICIENT_DEPTH",
				{
					...fast,
					contact: { ...fast.contact, vwap: null, slippageBps: null },
				},
			],
		] as const) {
			const result = resolve({
				...input,
				closed: { ...input.closed, fast: track },
			});
			expect(result).toMatchObject({
				ok: true,
				fast: { category, netDelta: null, fee: null, depthCost: null },
				paired: {
					count: 0,
					paperNet: null,
					fastDelta: null,
					slowDelta: null,
					difference: null,
				},
			});
		}
	});
	it.each([-1, 0, 1])(
		"uses receipt relative to the actual exit, not the next publication: %i ms",
		(offset) => {
			const input = evidence();
			const track = input.closed.slow;
			track.samples = 15;
			const requestAt = exitedAt - 1;
			Object.assign(track.contact, {
				requestAt,
				bookAt: requestAt,
				receivedAt: exitedAt + offset,
				ageMs: 1 + offset,
				roundTripMs: 1 + offset,
			});
			expect(resolve(input)).toMatchObject({
				ok: true,
				slow: { category: offset < 0 ? "PRICED" : "AT_OR_AFTER_EXIT" },
				paired: { count: offset < 0 ? 1 : 0 },
			});
		},
	);
	it("refuses counterfeit fills, stale snapshots, partial quantity, incorrect stop and arithmetic overflow", () => {
		const input = evidence();
		for (const patch of [
			{ outcome: "EXPIRED" as const },
			{ clientOrderId: "in" },
			{ price: null },
			{ fee: -1 },
			{ quantity: 1 },
			{ executedAt: exitedAt + 1 },
		])
			expect(resolve({ ...input, exit: { ...input.exit, ...patch } })).toEqual({
				ok: false,
				code: "INVALID_SETTLEMENT",
			});
		for (const patch of [
			{ quantity: 1 },
			{ stop: 0 },
			{ ageMs: 2001 },
			{ revision: 11 },
			{ vwap: 98 },
			{ slippageBps: NaN },
		]) {
			const bad = evidence();
			Object.assign(bad.closed.fast.contact, patch);
			expect(resolve(bad)).toEqual({ ok: false, code: "INVALID_CONTACT" });
		}
		input.entry.price = Number.MAX_VALUE;
		expect(resolve(input)).toEqual({ ok: false, code: "NUMERIC_RANGE" });
	});
});
