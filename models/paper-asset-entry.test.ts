import { describe, expect, it } from "vitest";
import { resolvePaperAssetEntry as decide } from "./paper-asset-entry.js";

// Chaque ligne donne les produits omis pour BUY, SELL breakout seul, puis tout autre SELL.
const matrix: [string, string[], string[], string[]][] = [
	["C", [], ["BTC", "ETH", "SOL", "XRP"], []],
	["BTC_RESTORE_SHORT", [], ["ETH", "SOL", "XRP"], []],
	["BTC_NO_LONG", ["BTC"], ["BTC", "ETH", "SOL", "XRP"], []],
	["XRP_NO_SHORT", [], ["BTC", "ETH", "SOL", "XRP"], ["XRP"]],
];
const others = [
	["ema-cross"],
	["rsi-reversion"],
	["breakout", "ema-cross"],
	["rsi-reversion", "breakout"],
	["ema-cross", "rsi-reversion"],
	["breakout", "ema-cross", "rsi-reversion"],
];

describe("P2.0b V1 — intention nette A0", () => {
	it.each(matrix)(
		"%s : quatre actifs, deux sens, contributeurs seuls ou en confluence",
		(variant, buy, solo, other) => {
			for (const asset of ["BTC", "ETH", "SOL", "XRP"]) {
				const productId = `${asset}-USD`;
				for (const [ids, omitted] of [
					[["breakout"], solo],
					...others.map((ids) => [ids, other] as const),
				] as const) {
					const strategyIds = Object.freeze(ids);
					for (const side of ["BUY", "SELL"]) {
						const order = Object.freeze({ productId, side, strategyIds });
						const expected =
							side === "BUY"
								? buy.includes(asset)
									? "OMIT_LONG"
									: "KEEP"
								: omitted.includes(asset)
									? "OMIT_SHORT"
									: "KEEP";
						expect(decide(variant, 0, order)).toBe(expected);
						for (const position of [-0.1, 0.1])
							expect(decide(variant, position, order)).toBe("KEEP");
					}
				}
			}
		},
	);
	it("refuse les bras inconnus ou combinés, positions non finies, produits et sens étrangers", () => {
		const order = {
			productId: "BTC-USD",
			side: "SELL",
			strategyIds: ["breakout"],
		};
		for (const variant of [
			"",
			"A",
			"B",
			"BTC_NO_LONG+XRP_NO_SHORT",
			"c",
			"toString",
		])
			expect(decide(variant, 0, order)).toBe("INVALID");
		for (const position of [NaN, Infinity, -Infinity])
			expect(decide("C", position, order)).toBe("INVALID");
		for (const invalid of [
			{ productId: "BTC" },
			{ productId: "DOGE-USD" },
			{ side: "SHORT" },
			{ side: "sell" },
			{ side: "" },
		])
			expect(decide("C", 1, { ...order, ...invalid })).toBe("INVALID");
	});
	it("refuse les intentions ou contributeurs mal formés avant toute exception, même en position", () => {
		type Order = Parameters<typeof decide>[2];
		const order = { productId: "BTC-USD", side: "SELL" };
		for (const strategyIds of [
			[],
			["breakout", "breakout"],
			["ema-cross", "unknown"],
			["rsi"],
			[""],
			Array(1),
			undefined,
			null,
			"breakout",
		]) {
			for (const position of [0, -1])
				expect(
					decide("BTC_RESTORE_SHORT", position, {
						...order,
						strategyIds,
					} as Order),
				).toBe("INVALID");
		}
		expect(decide("C", 0, null as unknown as Order)).toBe("INVALID");
	});
});
