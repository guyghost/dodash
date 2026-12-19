import { expect, it } from "vitest";
import { resolvePaperBreakEven as decide } from "./paper-break-even.js";

const bar = 300000;
const fixture = (long: boolean) => ({
	mode: "NET_AT_CLOSE" as const,
	protection: {
		side: long ? ("LONG" as const) : ("SHORT" as const),
		enteredAt: bar,
		averagePrice: 100,
		extremePrice: long ? 101 : 99,
		stopLossPrice: long ? 98 : 102,
		takeProfitPrice: long ? 105 : 95,
	},
	close: 100 * (long ? 1.0045 : 0.9955),
	closeAt: 2 * bar,
	intervalMs: bar,
	feeBps: 6,
	slippageBps: 2,
	pending: false,
	positionQuantity: long ? 1 : -1,
	averagePrice: 100,
	lastTradeAt: bar,
});
it.each([true, false])(
	"V1 — OFF, exact close threshold and both sides (long=%s)",
	(long) => {
		const x = fixture(long);
		const sign = long ? 1 : -1;
		expect(decide({ ...x, mode: "OFF" }).kind).toBe("KEEP");
		const { mode: _, ...implicit } = x;
		expect(decide(implicit).kind).toBe("KEEP");
		expect(decide({ ...x, close: x.close - sign * 0.00001 }).kind).toBe("KEEP");
		expect(decide({ ...x, close: x.close + sign * 0.00001 }).kind).toBe(
			"TIGHTEN",
		);
		expect(decide({ ...x, feeBps: 60 }).kind).toBe("KEEP");
		const r = decide(x);
		if (r.kind !== "TIGHTEN") throw Error(r.kind);
		expect(r.protection).toEqual({
			...x.protection,
			stopLossPrice: 100 / ((1 - sign * 0.0002) * (1 - sign * 0.0006)),
		});
		expect(decide({ ...x, protection: r.protection }).kind).toBe("KEEP");
	},
);
it.each([true, false])(
	"V2 — entry candle, partial bar, pending, tighter stop, flat and reentry (long=%s)",
	(long) => {
		const x = fixture(long);
		for (const patch of [
			{ closeAt: bar },
			{ pending: true },
			{ protection: { ...x.protection, stopLossPrice: long ? 100.2 : 99.8 } },
			{ positionQuantity: 0, averagePrice: 0, protection: null },
			...[bar + 1, 2 * bar].map((enteredAt) => ({
				lastTradeAt: enteredAt,
				protection: { ...x.protection, enteredAt },
			})),
		])
			expect(decide({ ...x, ...patch }).kind).toBe("KEEP");
	},
);
it("V1 — active diagnostic rejects stale identity, bad clock, price and costs", () => {
	const x = fixture(true);
	for (const patch of [
		{ close: NaN },
		{ close: 0 },
		{ intervalMs: 60000 },
		{ closeAt: bar + 1 },
		{ feeBps: -1 },
		{ slippageBps: 10000 },
		{ positionQuantity: -1 },
		{ averagePrice: 101 },
		{ lastTradeAt: 0 },
		{ protection: null },
		{ closeAt: 0 },
	])
		expect(decide({ ...x, ...patch }).kind).toBe("INVALID_BREAK_EVEN");
});
