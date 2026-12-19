import { allocateSignals, type AllocationInput } from "@dodash/allocator";
import { createProductId, createSignal } from "@dodash/domain";
import { ABC_PROTOCOL } from "@dodash/models";
import { describe, expect, it } from "vitest";
import { replayAbcEconomic } from "../scripts/parity-replay.js";
import { allocatePaperAbc } from "../src/paper-abc-economic.js";

function signal(
	strategyId: string,
	side: "BUY" | "SELL",
	suggestedSize = 2,
	id = "BTC-USD",
) {
	const product = createProductId(id);
	if (!product.ok) throw Error("INVALID_FIXTURE");
	const result = createSignal({
		strategyId,
		productId: product.value,
		side,
		suggestedSize,
		confidence: 1,
		reasonCode: "CONTROL",
	});
	if (!result.ok) throw Error("INVALID_FIXTURE");
	return result.value;
}
const breakout = signal("breakout", "SELL");
const input: AllocationInput = {
	agentId: "offline",
	cycleId: "cycle",
	decisionId: "decision",
	signals: [breakout],
	marketPrices: { "BTC-USD": 100, "ETH-USD": 100 },
	capitalAvailable: 10000,
	maxDecisionNotional: 1000,
	minNetQuantity: 0.000001,
	positionQuantities: { "BTC-USD": 0, "ETH-USD": 0 },
	combineMode: "MAX",
	allowShort: true,
	closeFullPositionOnSell: true,
};
const { A, B, C } = ABC_PROTOCOL.arms;

describe("P1.7b V1 — sized MAX allocation before risk", () => {
	it("rejects a mismatched mirror arm before loading the archive", async () => {
		await expect(replayAbcEconomic("A", C.configHash)).rejects.toThrow(
			"INVALID_ABC",
		);
	});
	it("preserves A including the final sized SELL", () => {
		expect(allocatePaperAbc(input, "A", A.configHash)).toEqual({
			allocation: allocateSignals(input),
			omitted: false,
		});
	});
	it.each(["B", "C"] as const)(
		"%s omits the sized intent without promoting an opposing minority",
		(arm) => {
			const mixed = {
				...input,
				signals: [breakout, signal("ema-cross", "BUY", 0.5)],
				maxDecisionNotional: 75,
			};
			expect(
				allocatePaperAbc(mixed, arm, ABC_PROTOCOL.arms[arm].configHash),
			).toEqual({
				allocation: allocateSignals({ ...mixed, signals: [] }),
				omitted: true,
				omission: {
					productId: "BTC-USD",
					strategyIds: ["breakout"],
					quantity: 0.75,
				},
			});
		},
	);
	it("keeps confluence, reductions, longs, non-breakout shorts and neutral signals", () => {
		for (const sample of [
			{ ...input, signals: [breakout, signal("ema-cross", "SELL")] },
			{ ...input, positionQuantities: { "BTC-USD": 3 } },
			{ ...input, signals: [signal("breakout", "BUY")] },
			{ ...input, signals: [signal("ema-cross", "SELL")] },
			{ ...input, signals: [] },
		])
			expect(allocatePaperAbc(sample, "C", C.configHash)).toEqual({
				allocation: allocateSignals(sample),
				omitted: false,
			});
	});
	it("rejects a swapped arm, non-MAX, spot, missing quantity and multiple orders", () => {
		expect(allocatePaperAbc(input, "A", B.configHash)).toBe("INVALID");
		for (const change of [
			{ combineMode: "SUM" as const },
			{ allowShort: false },
			{ positionQuantities: {} },
			{ positionQuantities: { "BTC-USD": NaN } },
			{ signals: [breakout, signal("ema-cross", "SELL", 1, "ETH-USD")] },
		])
			expect(allocatePaperAbc({ ...input, ...change }, "B", B.configHash)).toBe(
				"INVALID",
			);
	});
});
