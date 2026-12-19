import { expect, it } from "vitest";
import { resolvePaperMarketExecution as resolve } from "./paper-market-execution.js";

const T = 86_400_000,
	D = 300_000;
const request = {
	mode: "PAPER_WAKE",
	decisionPrice: 69.825,
	decisionClose: T,
	wakeAt: T + 1,
	intervalMs: D,
} as const;
it.each([0, 1, D - 1])(
	"V1: accepte un réveil à T+%i sans open futur",
	(delay) => {
		expect(resolve({ ...request, wakeAt: T + delay })).toEqual({
			kind: "EXECUTE_NOW",
			referencePrice: 69.825,
			executedAt: T + delay,
		});
	},
);
it("V1: NEXT_OPEN ne produit aucun fill, mode inconnu sans repli", () => {
	expect(resolve({ ...request, mode: "NEXT_OPEN" })).toEqual({
		kind: "NEXT_OPEN",
	});
	expect(resolve({ ...request, mode: "OTHER" as never })).toEqual({
		kind: "INVALID",
		code: "INVALID_MARKET_MODE",
	});
});
it("V1: refuse horloges, durées et prix invalides", () => {
	for (const patch of [
		{ decisionClose: -1 },
		{ decisionClose: T + 0.5 },
		{ wakeAt: T - 1 },
		{ wakeAt: T + D },
		{ wakeAt: NaN },
		{ intervalMs: 60_000 },
		{ decisionClose: Number.MAX_SAFE_INTEGER, wakeAt: Number.MAX_SAFE_INTEGER },
	])
		expect(resolve({ ...request, ...patch })).toEqual({
			kind: "INVALID",
			code: "INVALID_MARKET_CLOCK",
		});
	for (const decisionPrice of [0, -1, NaN, Infinity])
		expect(resolve({ ...request, decisionPrice })).toEqual({
			kind: "INVALID",
			code: "INVALID_MARKET_PRICE",
		});
});
