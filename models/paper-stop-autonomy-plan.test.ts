import { describe, expect, it } from "vitest";
import {
	buildAutonomyPlan as build,
	validateAutonomyPlan as validate,
} from "./paper-stop-autonomy-plan.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

// Synthetic handoff identities only. No prices or journal needed.
function slot(productId: string, slotAt: number) {
	return {
		productId,
		slotAt,
		shared: slotAt % 15000 === 0,
		revision: Math.floor(
			(slotAt + 5 - grid.startAt - grid.publicationDelayMs) / grid.intervalMs,
		),
	};
}
const first = grid.firstDueAt + 5000;
function witness() {
	const slots = [];
	for (let i = 1; i < 18 * 60; i++) {
		const at = grid.firstDueAt + i * 5000;
		slots.push(slot("XRP-USD", at));
		if (i === 1 || i % 3 === 0) slots.push(slot("ETH-USD", at));
	}
	for (const n of [1, 3, 121, 123, 241, 242, 243, 361, 363])
		slots.push(slot("SOL-USD", grid.firstDueAt + n * 5000));
	return slots;
}

describe("P2.1g V1 — precomputed physical transport schedule", () => {
	it("interleaves all 288 candle grids and 1448 physical L2 calls, including 722 shared slots", () => {
		const source = witness();
		const plan = build(source);
		expect(plan).toHaveLength(2600);
		const candles = plan.filter((a) => a.kind === "CANDLE"),
			books = plan.filter((a) => a.kind === "L2");
		expect(books).toHaveLength(1448);
		expect(books.filter((a) => a.shared)).toHaveLength(722);
		expect(candles).toHaveLength(1152);
		expect(candles.reduce((n, a) => n + (a.revision === 1 ? 201 : 2), 0)).toBe(
			3100,
		);
		const expected = new Set(source.map((a) => `${a.productId}:${a.slotAt}`));
		for (const a of books)
			expect(expected.delete(`${a.productId}:${a.slotAt}`)).toBe(true);
		expect(expected.size).toBe(0);
		expect(candles.map((a) => [a.slotAt, a.productId])).toEqual(
			Array.from({ length: 288 }, (_, i) =>
				grid.products.map((id) => [grid.firstDueAt + i * 300000, id]),
			).flat(),
		);
		const delays = plan.map((a) => a.sendAt - a.slotAt);
		expect([Math.min(...delays), Math.max(...delays)]).toEqual([5, 450]);
		expect(
			plan.every(
				(a, i) => Object.isFrozen(a) && (!i || a.sendAt >= plan[i - 1]!.sendAt),
			),
		).toBe(true);
		expect(Object.isFrozen(plan)).toBe(true);
		expect(validate(JSON.parse(JSON.stringify(plan)))).toBe(true);
		const reversed = source.reverse().map((a) => ({
			...a,
			sentAt: a.slotAt + 5,
			receivedAt: null,
			bookAt: null,
			stop: 123,
		}));
		expect(build(reversed)).toEqual(plan);
	});
	it("keeps dense nominal traffic inside each half-open rolling minute across boundaries", () => {
		const source = Array.from({ length: 36 }, (_, i) =>
			grid.products.map((id) => slot(id, first + i * 5000)),
		).flat();
		const plan = build(source).filter((a) => a.kind === "L2");
		expect(plan).toHaveLength(144);
		for (let i = 48; i < plan.length; i++)
			expect(plan[i]!.sendAt - plan[i - 48]!.sendAt).toBe(60000);
	});
	it("bounds the physical and shared counts assigned to a single revision", () => {
		const start = grid.firstDueAt + grid.intervalMs;
		for (const step of [5000, 15000]) {
			const source = Array.from({ length: grid.intervalMs / step }, (_, i) =>
				grid.products.map((id) => slot(id, start + i * step)),
			).flat();
			const plan = build(source);
			expect(validate(plan)).toBe(true);
			// +0 puts this additional dispatch just before the next publication.
			const slotAt = start + grid.intervalMs;
			const extra = {
				kind: "L2",
				productId: "BTC-USD",
				slotAt,
				sendAt: slotAt,
				shared: true,
				revision: 2,
			};
			expect(
				validate([...plan, extra].sort((a, b) => a.sendAt - b.sendAt)),
			).toBe(false);
		}
	});
	it("breaks equal send times by family then product; one identity cannot be re-sent later", () => {
		const at = grid.firstDueAt + 12 * grid.intervalMs;
		const plan = build(grid.products.map((id) => slot(id, at)));
		const tied = plan.map((a) =>
			a.slotAt === at ? { ...a, sendAt: at + 5 } : a,
		);
		const group = tied.filter((a) => a.slotAt === at);
		expect(group.map((a) => a.kind)).toEqual([
			"CANDLE",
			"L2",
			"CANDLE",
			"L2",
			"CANDLE",
			"L2",
			"CANDLE",
			"L2",
		]);
		expect(validate(tied)).toBe(false);
		const canonical = tied.filter((a) => a.slotAt !== at);
		const index = canonical.findIndex((a) => a.slotAt > at);
		canonical.splice(
			index,
			0,
			...group.filter((a) => a.kind === "CANDLE"),
			...group.filter((a) => a.kind === "L2"),
		);
		expect(validate(canonical)).toBe(true);
		canonical.splice(index + 8, 0, { ...group[1]!, sendAt: at + 6 });
		expect(validate(canonical)).toBe(false);
	});
	it("rejects reordered, missing or malformed candles, even when total cardinality looks right", () => {
		const plan = build([]),
			a = plan[0]!;
		expect(validate(plan)).toBe(true);
		expect(validate(plan.slice(1))).toBe(false);
		expect(validate([...plan].reverse())).toBe(false);
		for (const bad of [
			{ revision: 2 },
			{ productId: "DOGE-USD" },
			{ shared: true },
			{ slotAt: a.slotAt + 1 },
			{ sendAt: a.slotAt - 1 },
			{ sendAt: a.slotAt + 501 },
			{ sendAt: a.slotAt + 0.5 },
			{ kind: "MARKET" },
			{ productId: plan[1]!.productId },
		])
			expect(validate([{ ...a, ...bad }, ...plan.slice(1)])).toBe(false);
		expect(validate([{ ...a, sendAt: a.slotAt }, ...plan.slice(1)])).toBe(true);
		expect(
			validate([
				...plan.slice(0, -1),
				{ ...plan.at(-1)!, sendAt: grid.lastDueAt + 500 },
			]),
		).toBe(true);
		for (const malformed of [
			null,
			{},
			[],
			[null, ...plan.slice(1)],
			Array(grid.maxCandlePosts + grid.maxL2Reads + 1),
		])
			expect(validate(malformed)).toBe(false);
	});
	it("rejects stale L2 projections, off-grid slots, incorrect sharing, wrong publication and duplicate identities", () => {
		const good = slot("BTC-USD", first);
		for (const bad of [
			{ ...good, slotAt: first + 1 },
			{ ...good, slotAt: NaN },
			{ ...good, productId: "X" },
			{ ...good, shared: true },
			{ ...good, revision: 2 },
			slot("BTC-USD", grid.endAt),
			slot("BTC-USD", grid.firstDueAt - 5000),
			{ ...slot("BTC-USD", first + 10000), shared: false },
		])
			expect(() => build([bad])).toThrow("INVALID_PLAN");
		expect(() => build([good, good])).toThrow("INVALID_PLAN");
		const boundary = grid.firstDueAt + grid.intervalMs;
		const plan = build([slot("ETH-USD", boundary)]);
		const read = plan.find((a) => a.kind === "L2")!;
		expect(read).toMatchObject({ revision: 2, shared: true });
		const without = plan.filter((a) => a !== read);
		const withDelay = (delay: number, revision = 2) =>
			[...without, { ...read, sendAt: boundary + delay, revision }].sort(
				(a, b) => a.sendAt - b.sendAt,
			);
		expect(validate(withDelay(0, 1))).toBe(true);
		expect(validate(withDelay(0))).toBe(false);
		expect(validate(withDelay(1))).toBe(true);
		expect(validate(withDelay(1, 1))).toBe(false);
		expect(validate(withDelay(500))).toBe(true);
		expect(validate(withDelay(501))).toBe(false);
		expect(validate(withDelay(-1, 1))).toBe(false);
	});
});
