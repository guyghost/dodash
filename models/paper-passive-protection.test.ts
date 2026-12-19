import { expect, it } from "vitest";
import { resolvePassiveProtectionAnchor as anchor } from "./paper-passive-protection.js";
import { resolvePaperPositionProtection as protect } from "./paper-position-protection.js";

const start = 1795958400000,
	intervalMs = 300000;
const settlementCandle = {
	start,
	open: 0.92903,
	high: 0.94554,
	low: 0.92874,
	close: 0.94203,
};
const input = {
	decisionClose: start,
	intervalMs,
	executedAt: start + intervalMs,
	mode: "SETTLEMENT_CLOSE",
	fillPrice: 0.92921,
	settlementCandle,
} as const;
it("V1: rejette mode, temps et prix incohérents sans repli", () => {
	for (const patch of [
		{ mode: "unknown" as never },
		{ decisionClose: -1 },
		{ executedAt: start },
		{ decisionClose: start + 1 },
		{ intervalMs: 1 },
		{ executedAt: Infinity },
		{ fillPrice: 0 },
		{ fillPrice: NaN },
		...[
			{ open: 0 },
			{ start: start + 1 },
			{ low: 1 },
			{ high: 0.93 },
			{ close: -1 },
			{ low: Infinity },
		].map((c) => ({ settlementCandle: { ...settlementCandle, ...c } })),
	])
		expect(anchor({ ...input, ...patch })).toEqual({
			kind: "INVALID",
			code: "INVALID_PASSIVE_ANCHOR",
		});
});
it("V1/V2: XRP 29 novembre, moyenne maker conservée, seules les clôtures sont éligibles", () => {
	const result = anchor(input);
	expect(result).toEqual(
		anchor({
			...input,
			settlementCandle: { ...settlementCandle, high: 2, low: 0.1 },
		}),
	);
	for (const mode of ["FILL_PRICE", "SETTLEMENT_CLOSE"] as const) {
		const a = anchor({ ...input, mode });
		if (a.kind !== "ANCHOR") throw Error(a.code);
		const averagePrice = input.fillPrice * 1.0001;
		const position = protect(null, {
			candles: [a.candle],
			positionQuantity: 877.2729866110731,
			averagePrice,
			enteredAt: input.executedAt,
			timeframeMs: intervalMs,
			risk: { stopLossBps: 50, takeProfitBps: 150 },
		});
		expect(position?.averagePrice).toBe(averagePrice);
		expect(position?.extremePrice).toBe(
			mode === "FILL_PRICE" ? averagePrice : settlementCandle.close,
		);
	}
});
