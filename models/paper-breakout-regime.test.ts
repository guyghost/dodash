import { expect, it } from "vitest";
import { resolvePaperBreakoutRegime as resolve } from "./paper-breakout-regime.js";
import { filterPaperEntrySignals } from "./paper-signal-policy.js";

const bull = {
	emaFast: 100,
	emaSlow: 100,
	plusDi: 26,
	minusDi: 20,
	trendStrength: 20,
	rsi: 50,
};
const bear = {
	...bull,
	emaFast: 99,
	plusDi: 20,
	minusDi: 25,
	trendStrength: 15,
};
const base = {
	mode: "DIRECTIONAL",
	positionSide: "FLAT",
	side: "BUY",
	strategyId: "breakout",
	indicators: bull,
	timeframeMs: 300000,
} as const;
it("V1 — directional boundaries and incomplete inputs", () => {
	expect(resolve(base)).toBe("KEEP");
	for (const indicators of [
		null,
		{ ...bull, plusDi: 25 },
		{ ...bull, trendStrength: 19.99 },
		{ ...bull, emaFast: 99 },
		bear,
		{ ...bull, plusDi: Infinity },
		{ ...bull, minusDi: NaN },
		{ emaFast: 100, emaSlow: 99, trendStrength: 21, rsi: 50 },
	])
		expect(resolve({ ...base, indicators })).toBe("SKIP_BREAKOUT");
	expect(resolve({ ...base, side: "SELL", indicators: bear })).toBe("KEEP");
	for (const indicators of [
		bull,
		{ ...bear, minusDi: 24 },
		{ ...bear, emaFast: 100 },
		{ ...bear, trendStrength: 14.99 },
	])
		expect(resolve({ ...base, side: "SELL", indicators })).toBe(
			"SKIP_BREAKOUT",
		);
});
it("V2 — OFF, other intervals, positions and HOLD pass through", () => {
	const neutral = { ...base, indicators: null };
	const { mode: _, ...implicit } = neutral;
	expect(resolve(implicit)).toBe("KEEP");
	for (const patch of [
		{ mode: "OFF" },
		{ positionSide: "LONG" },
		{ positionSide: "SHORT" },
		{ side: "HOLD" },
		{ timeframeMs: 60000 },
		{ strategyId: "ema-cross" },
		{ strategyId: "rsi-reversion" },
	] as const)
		expect(resolve({ ...neutral, ...patch })).toBe("KEEP");
});
it("V1/V2 — ordinary ADX floor survives; EMA confluence and survivor sizing use raw signals", () => {
	const signal = {
		strategyId: "breakout",
		productId: "BTC-USD",
		confidence: 0.8,
		suggestedSize: 2,
		reasonCode: "test",
		side: "BUY",
	} as const;
	const common = {
		productId: signal.productId,
		timeframeMs: 300000,
		triggeredAt: 300000,
		lastTradeAt: null,
		riskCooldownMs: 0,
		candles: [{ start: 0, open: 99, low: 99, high: 100, close: 100 }],
		previousIndicators: null,
	};
	const sell = { ...signal, side: "SELL" } as const;
	expect(
		filterPaperEntrySignals({
			...common,
			candles: [{ start: 0, open: 100, low: 99, high: 100, close: 99 }],
			indicators: bear,
			signals: [sell],
		}),
	).toEqual([]);
	const indicators = { ...bull, plusDi: 20 };
	const signals = [
		signal,
		{ ...signal, strategyId: "ema-cross" },
		{ ...signal, strategyId: "rsi-reversion" },
		{ ...signal, side: "HOLD" },
	] as const;
	const entries = filterPaperEntrySignals({ ...common, indicators, signals });
	expect(entries.map((e) => e.signal)).toEqual(signals);
	const kept = entries.filter(
		({ signal }) => resolve({ ...base, ...signal, indicators }) === "KEEP",
	);
	expect(kept).toEqual(entries.slice(1));
	expect(kept[0]).toBe(entries[1]);
});
