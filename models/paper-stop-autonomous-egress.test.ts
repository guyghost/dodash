import { describe, expect, it } from "vitest";
import {
	resolveAutonomousEgressBudget as budget,
	autonomousEgressWeight as weight,
} from "./paper-stop-autonomous-egress.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";

const at = grid.firstDueAt + grid.intervalMs;
const allocation = {
	verified: true,
	costsKnown: true,
	egress: "unit-A",
	actualEgress: "unit-A",
	validFrom: grid.startAt,
	validUntil: grid.endAt + 120000,
	leaseUntil: grid.endAt + 120000,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 1008,
};
function attempts(slotAt = at, family: "CANDLE" | "L2" = "L2", revision = 1) {
	return grid.products.map((productId) => ({
		family,
		productId,
		slotAt,
		reservedAt: slotAt,
		generation: 1,
		revision,
		parentHash: "a".repeat(64),
	}));
}
const books = attempts(),
	initial = attempts(grid.firstDueAt, "CANDLE"),
	next = attempts(at, "CANDLE", 2),
	group = [...next, ...books];
const tail = Array.from({ length: 12 }, (_, i) =>
	attempts(at - 60000 + i * 5000),
).flat();
describe("P2.1z2 V2 shared DAY egress", () => {
	it("rounds each response separately and requires headroom even for one L2", () => {
		expect([...initial, ...next, ...books].map(weight)).toEqual([
			24, 24, 24, 24, 21, 21, 21, 21, 2, 2, 2, 2,
		]);
		expect(budget([], initial, allocation, grid.firstDueAt)).toBe("RESERVED");
		expect(budget(tail.slice(4), group, allocation, at)).toBe("RESERVED");
		expect(budget([], books, null, at)).toBe("BUDGET");
	});
	it.each([
		{ verified: false },
		{ costsKnown: false },
		{ egress: "" },
		{ actualEgress: "other" },
		{ validFrom: at + 1 },
		{ validUntil: allocation.leaseUntil - 1 },
		{ leaseUntil: at },
		{ otherUnitsPerMinute: 1009 },
		{ unitsPerMinute: 191 },
		{ otherUnitsPerMinute: -1 },
		{ otherUnitsPerMinute: NaN },
	])("requires verified finite full lease allocation: %j", (delta) => {
		expect(budget([], books.slice(0, 1), { ...allocation, ...delta }, at)).toBe(
			"BUDGET",
		);
	});
	it("retains unresolved attempts up to their latest possible handoff after restart", () => {
		expect(budget(tail, group, allocation, at + 499)).toBe("BUDGET");
		expect(budget(tail, group, allocation, at + 500)).toBe("RESERVED");
		const actual = tail.map((a) => ({ ...a, sentAt: a.slotAt + 1 }));
		expect(budget(actual, group, allocation, at)).toBe("BUDGET");
		expect(budget(actual, group, allocation, at + 1)).toBe("RESERVED");
		expect(budget(books, books, allocation, at)).toBe("BUDGET");
	});
	it("refuses malformed history, altered vectors, stale or future timestamps and off-grid attempts", () => {
		for (const delta of [
			{ sentAt: null },
			{ sentAt: at + 1 },
			{ sentAt: at - 1 },
			{ slotAt: at + 1 },
			{ generation: 0 },
			{ productId: "X" },
			{ revision: 0 },
		])
			expect(
				budget(
					[{ ...books[0], ...delta } as (typeof books)[number]],
					next,
					allocation,
					at,
				),
			).toBe("INVALID_JOURNAL");
		for (const g of [
			[],
			next.slice(1),
			next.toReversed(),
			group.map((a, i) => (i === 1 ? { ...a, parentHash: "b".repeat(64) } : a)),
			attempts(grid.endAt),
			attempts(at, "CANDLE", 1),
		])
			expect(budget([], g, allocation, at)).toBe("INVALID_JOURNAL");
		expect(budget([], books, allocation, at + 501)).toBe("INVALID_JOURNAL");
		expect(budget([...books, ...books], next, allocation, at)).toBe(
			"INVALID_JOURNAL",
		);
	});
	it("admits only the last midnight candle, not L2 beyond DAY", () => {
		expect(
			budget(
				[],
				attempts(grid.lastDueAt, "CANDLE", grid.count),
				allocation,
				grid.lastDueAt,
			),
		).toBe("RESERVED");
		expect(budget([], attempts(grid.endAt), allocation, grid.endAt)).toBe(
			"INVALID_JOURNAL",
		);
	});
});
