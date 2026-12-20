import { describe, expect, it } from "vitest";
import { resolvePaperImmediateTakeProfit as resolve } from "./paper-immediate-take-profit.js";
import {
	evaluatePaperOpenPositionExit,
	type PaperOpenPositionExitDecision,
} from "./paper-signal-policy.js";

const tp = {
	kind: "EXIT",
	reasonCode: "PAPER_TAKE_PROFIT",
	side: "SELL",
	quantity: 1.25,
	forceMarketExecution: false,
	wickTakeProfitPrice: null,
} as const;
function unchanged(decision: PaperOpenPositionExitDecision) {
	for (const mode of ["C", "TP_MARKET"])
		expect(resolve(mode, decision)).toBe(decision);
}

describe.each(["LONG", "SHORT"] as const)("P2.0e V1 — %s", (side) => {
	const long = side === "LONG";
	const target = long ? 102 : 98;
	const start = 900_000,
		timeframeMs = 300_000;
	function ordinary(close: number, collision = false, entry = false) {
		const enteredAt = entry ? start + timeframeMs : start;
		return evaluatePaperOpenPositionExit({
			productId: "ETH-USD",
			timeframeMs,
			enteredAt,
			positionQuantity: long ? 1.25 : -1.25,
			averagePrice: 100,
			lastCandle: {
				start,
				open: 100,
				high: long || collision ? 103 : 100,
				low: !long || collision ? 97 : 100,
				close,
			},
			protection: {
				side,
				enteredAt,
				averagePrice: 100,
				extremePrice: 100,
				stopLossPrice: long ? 99 : 101,
				takeProfitPrice: target,
			},
			signals: [
				{
					strategyId: "breakout",
					productId: "ETH-USD",
					side: "BUY",
					confidence: 0.7,
					suggestedSize: 1,
					reasonCode: "BREAKOUT_UP",
				},
			],
		});
	}
	it.each(["clôture", "mèche"])(
		"seul le mode TP_MARKET transforme une prise de bénéfice sur %s sans mutation",
		(trigger) => {
			const decision = ordinary(trigger === "clôture" ? target : 100);
			const expected = {
				...tp,
				side: long ? "SELL" : "BUY",
				wickTakeProfitPrice: trigger === "mèche" ? target : null,
			};
			expect(decision).toEqual(expected);
			expect(resolve("C", decision)).toBe(decision);
			expect(resolve("TP_MARKET", decision)).toEqual({
				...expected,
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			});
			expect(decision).toEqual(expected);
		},
	);
	it("respecte le stop même si la clôture atteint la cible", () => {
		const decision = ordinary(target, true);
		expect(decision).toMatchObject({
			kind: "EXIT",
			reasonCode: "PAPER_STOP_LOSS",
			forceMarketExecution: true,
		});
		unchanged(decision);
	});
	it("ne réinterprète pas les mèches de la bougie d’entrée ni les signaux", () => {
		const decision = ordinary(100, true, true);
		expect(decision).toMatchObject({
			kind: "FILTER_SIGNALS",
			signals: [{ reasonCode: "BREAKOUT_UP" }],
		});
		unchanged(decision);
	});
});

it("V1 — préserve le stop suiveur et le retournement du leader", () => {
	unchanged({
		...tp,
		reasonCode: "PAPER_TRAILING_STOP",
		forceMarketExecution: true,
	});
	unchanged({ ...tp, reasonCode: "PAPER_LEADER_REVERSAL" });
});
it("V1 — rejette tout autre mode avant la sélection du motif", () => {
	for (const mode of ["", "A", "MARKET", "tp_market"]) {
		expect(resolve(mode, tp)).toBe("INVALID");
		expect(resolve(mode, { kind: "FILTER_SIGNALS", signals: [] })).toBe(
			"INVALID",
		);
	}
});
it.each(["C", "TP_MARKET"])(
	"V1 — %s refuse toute prise de bénéfice incohérente",
	(mode) => {
		for (const change of [
			{ side: "HOLD" },
			{ forceMarketExecution: true },
			{ forceMarketExecution: undefined },
			...[0, -1, NaN, Infinity, undefined].flatMap((value) => [
				{ quantity: value },
				{ wickTakeProfitPrice: value },
			]),
		]) {
			expect(
				resolve(mode, { ...tp, ...change } as PaperOpenPositionExitDecision),
			).toBe("INVALID");
		}
	},
);
