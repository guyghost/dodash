import { expect, it } from "vitest";
import { resolvePaperReplayDailyRisk as assess } from "./paper-replay-daily-risk.js";

const day = 86400000,
	step = 300000,
	wakeAt = day + 1;
const mark = {
	price: 100,
	source: "HYPERLIQUID_CANDLE_CLOSE",
	timeframe: "FIVE_MINUTE",
	candleClosedAt: day - step,
	maxMarketStalenessMs: 1000,
} as const;
const valuation = { cash: 1000, positionQuantity: 1, asOf: wakeAt, mark };
const input = {
	phase: "OPEN",
	currentWindow: { utcDayStart: 0, openingEquity: 1200 },
	currentDailyPnl: -100,
	wakeAt,
	valuation,
} as const;
it("V1 ouvre à plat sans marque, jamais au coût sur position ouverte", () => {
	const initial = {
		...input,
		currentWindow: null,
		valuation: { ...valuation, positionQuantity: 0, mark: null },
	};
	expect(assess(initial)).toMatchObject({
		ok: true,
		value: { dailyPnl: 0, window: { openingEquity: 1000 } },
	});
	expect(
		assess({
			...initial,
			valuation: { ...initial.valuation, positionQuantity: 1 },
		}).ok,
	).toBe(false);
});
it.each([1, -1])(
	"V1/V2 ouverture sur marque datée stale et publication après frais (%i)",
	(positionQuantity) => {
		const prior = { ...valuation, positionQuantity };
		const opened = assess({ ...input, valuation: prior });
		if (!opened.ok) throw Error(opened.error.code);
		const currentWindow = opened.value.window;
		expect(currentWindow).toEqual({
			utcDayStart: day,
			openingEquity: 1000 + 100 * positionQuantity,
		});
		const now = {
			...prior,
			mark: { ...mark, candleClosedAt: day, price: 105 },
		};
		const before = assess({
			...input,
			phase: "BEFORE_RISK",
			currentWindow,
			valuation: now,
		});
		expect(before).toMatchObject({
			ok: true,
			value: { window: currentWindow, dailyPnl: 5 * positionQuantity },
		});
		const published = assess({
			...input,
			phase: "PUBLISH",
			currentWindow,
			valuation: {
				...now,
				cash: 1000 + 105 * positionQuantity - 1,
				positionQuantity: 0,
			},
		});
		expect(published).toMatchObject({
			ok: true,
			value: { window: currentWindow, dailyPnl: 5 * positionQuantity - 1 },
		});
	},
);
it("V1 refuse trou, futur, date, horloge et réouverture en phase de risque", () => {
	for (const patch of [
		{ wakeAt: day },
		{ currentDailyPnl: NaN },
		{ currentWindow: { utcDayStart: day * 2, openingEquity: 10 } },
		{ phase: "INVALID" as never },
		{
			phase: "PUBLISH" as const,
			valuation: { ...valuation, mark: { ...mark, candleClosedAt: day } },
		},
		...[day, day + step, day - step * 2].map((candleClosedAt) => ({
			valuation: { ...valuation, mark: { ...mark, candleClosedAt } },
		})),
	])
		expect(assess({ ...input, ...patch })).toEqual({
			ok: false,
			error: { code: "INVALID_REPLAY_DAILY_RISK" },
		});
});
