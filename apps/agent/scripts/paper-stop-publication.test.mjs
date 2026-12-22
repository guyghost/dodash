import { autonomyL2Delay } from "@dodash/models";
import { expect, it } from "vitest";
import { dayBatches } from "./paper-stop-day-engine.mjs";
import {
	publicationReport,
	runPublication,
} from "./paper-stop-publication.mjs";
import { measureStopPublication } from "./paper-stop-publication-timing.mjs";

function fixture() {
	const steps = dayBatches().map(({ close, series }, i) => ({
		book: {
			revision: i + 1,
			closeAt: close,
			candles: Object.fromEntries(
				series.map(({ productId, candles }) => [productId, [candles.at(-1)]]),
			),
		},
		decisions: [{ positionQuantity: Number(i === 1 || i === 5) }],
		operations: [],
		omissions: [],
	}));
	const calls = [];
	let prior,
		time = 0;
	const load = async () => ({
		enduranceIndicators: async (batch, { control: { cursor }, books }) => {
			expect(batch.close).toBe(steps[cursor].book.closeAt);
			expect(books.A.candles).toEqual(steps[cursor - 1].book.candles);
			calls.push(cursor);
			return {
				closedBatch: Object.fromEntries(
					batch.series.map(({ productId, candles }) => [
						productId,
						candles.slice(1),
					]),
				),
			};
		},
		stepPaperAbcBook: async ({ previous, arm }) => {
			const cursor = calls.at(-1);
			expect(arm).toBe("C");
			expect(previous).not.toBe(steps[cursor - 1].book);
			if (cursor === 2 || cursor === 6) expect(previous).toBe(prior);
			else expect(previous).toEqual(steps[cursor - 1].book);
			prior = structuredClone(steps[cursor].book);
			return {
				next: prior,
				decisions: steps[cursor].decisions,
				operations: [],
				omitted: [],
			};
		},
	});
	return { steps, calls, load, clock: () => ++time };
}
it("V2: restores one checkpoint per exposed block and propagates only completed steps", async () => {
	const { steps, calls, load, clock } = fixture();
	expect(await measureStopPublication(steps, load, clock)).toEqual(
		[2, 3, 6, 7].map((revision) => ({
			revision,
			indicatorsMs: 1,
			portfolioMs: 1,
			parityMs: 1,
		})),
	);
	expect(calls).toEqual([1, 2, 5, 6]);
});
it("V2: rejects missing steps, nonpositive phases and mismatched operations before continuing", async () => {
	const { steps, calls, load, clock } = fixture();
	await expect(measureStopPublication([], load, clock)).rejects.toThrow(
		"INVALID_STEPS",
	);
	await expect(measureStopPublication(steps, load, () => 0)).rejects.toThrow(
		"INVALID_TIMING",
	);
	steps[1].operations.push({});
	await expect(measureStopPublication(steps, load, clock)).rejects.toThrow(
		"PARITY_MISMATCH",
	);
	expect(calls).toEqual([1, 1]);
});
it("V2: refuses ambiguous commands and foreign timing witnesses", async () => {
	for (const args of [
		["arm"],
		["measure", "a", "b", "c"],
		["verify", "a", "b"],
		["verify", "a", "b", "--live"],
	])
		await expect(runPublication(args)).rejects.toThrow("INVALID_COMMAND");
	expect(() =>
		publicationReport({ head: "a", tip: "b" }, { head: "a", tip: "c" }),
	).toThrow("INVALID_WITNESS");
});
it("V3: uses the same slot delays for unissued ETH and XRP, refusing off-grid inputs", () => {
	expect(autonomyL2Delay(1801363560000, "ETH-USD")).toBe(14);
	expect(autonomyL2Delay(1801363560000, "XRP-USD")).toBe(33);
	expect(() => autonomyL2Delay(1, "ETH-USD")).toThrow("INVALID_PLAN");
	expect(() => autonomyL2Delay(0, "UNKNOWN")).toThrow("INVALID_PLAN");
});
