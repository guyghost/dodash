import { describe, expect, it } from "vitest";
import { resolvePaperConfluence as resolve } from "./paper-confluence.js";
import { filterPaperEntrySignals } from "./paper-signal-policy.js";

type Signals = Parameters<typeof resolve>[2];
function matrix(adx: number, raw: Signals, kept: Signals = raw) {
	return ["C", "ADX_AFTER", "REQUIRE_SURVIVOR", "DUAL_ONLY"].map((mode) =>
		resolve(mode, adx, raw, kept),
	);
}
const keep = ["KEEP", "KEEP", "KEEP", "KEEP"];
const invalid = ["INVALID", "INVALID", "INVALID", "INVALID"];

describe.each(["BUY", "SELL"] as const)("P2.0j V1 — %s", (side) => {
	const ema = { strategyId: "ema-cross", side };
	const breakout = { strategyId: "breakout", side };
	const rsi = { strategyId: "rsi-reversion", side };
	const hold = { ...breakout, side: "HOLD" };
	const opposite = { ...breakout, side: side === "BUY" ? "SELL" : "BUY" };
	it("sépare la borne ADX stricte et la disparition du confirmateur brut", () => {
		const both = [ema, breakout];
		expect(matrix(21.999, both, [ema])).toEqual([
			"KEEP",
			"OMIT",
			"OMIT",
			"OMIT",
		]);
		expect(matrix(22, both, [ema])).toEqual(["KEEP", "KEEP", "OMIT", "OMIT"]);
		expect(matrix(100, both, [ema])).toEqual(["KEEP", "KEEP", "OMIT", "OMIT"]);
		expect(matrix(22, [ema])).toEqual(["KEEP", "KEEP", "KEEP", "OMIT"]);
		expect(matrix(21.999, [ema])).toEqual(["KEEP", "OMIT", "KEEP", "OMIT"]);
		expect(matrix(18, both, [breakout, ema])).toEqual(keep);
		expect(matrix(18, both, [breakout])).toEqual([
			"KEEP",
			"KEEP",
			"KEEP",
			"OMIT",
		]);
	});
	it("ignore HOLD et les décisions vides, ne confond jamais RSI ou opposition et confirmation", () => {
		expect(matrix(0, [])).toEqual(keep);
		expect(matrix(0, [ema, breakout], [])).toEqual(keep);
		expect(matrix(20, [ema, hold], [hold])).toEqual(keep);
		expect(matrix(20, [ema, hold])).toEqual(["KEEP", "OMIT", "KEEP", "OMIT"]);
		expect(matrix(20, [ema, rsi])).toEqual(["KEEP", "OMIT", "KEEP", "OMIT"]);
		expect(matrix(20, [rsi])).toEqual(["KEEP", "KEEP", "KEEP", "OMIT"]);
		expect(matrix(20, [ema, opposite], [ema])).toEqual([
			"KEEP",
			"OMIT",
			"KEEP",
			"OMIT",
		]);
		expect(matrix(20, [ema, opposite])).toEqual([
			"KEEP",
			"INVALID",
			"INVALID",
			"INVALID",
		]);
		expect(
			matrix(20, [ema, breakout, { ...rsi, side: opposite.side }]),
		).toEqual(["KEEP", "INVALID", "INVALID", "INVALID"]);
	});
	it("observe la politique ordinaire une seule fois sans modifier confiance, taille ou signaux", () => {
		const raw = Object.freeze(
			[ema, breakout].map((signal) =>
				Object.freeze({
					...signal,
					productId: "ETH-USD",
					reasonCode: "TEST",
					confidence: 0.85,
					suggestedSize: 2,
				}),
			),
		);
		const entries = filterPaperEntrySignals({
			productId: "ETH-USD",
			timeframeMs: 300000,
			triggeredAt: 300000,
			lastTradeAt: null,
			riskCooldownMs: 0,
			candles: [{ start: 0, open: 100, low: 99, high: 101, close: 100 }],
			indicators: { emaFast: 100, emaSlow: 100, rsi: 50, trendStrength: 17 },
			previousIndicators: null,
			signals: raw,
		});
		const kept = Object.freeze(entries.map(({ signal }) => signal));
		expect(kept).toEqual([raw[0]]);
		const before = structuredClone({ raw, entries });
		expect(matrix(17, raw, kept)).toEqual(["KEEP", "OMIT", "OMIT", "OMIT"]);
		expect({ raw, entries }).toEqual(before);
	});
});
it("V1 — aucune combinaison de modes, ADX invalide, stratégie étrangère, doublon ou signal réintroduit", () => {
	const ema = { strategyId: "ema-cross", side: "BUY" };
	const sell = { ...ema, side: "SELL" };
	for (const mode of ["", "A", "DUAL_ONLY+ADX_AFTER", "toString"])
		expect(resolve(mode, 20, [], [])).toBe("INVALID");
	for (const adx of [-0.1, 100.1, NaN, Infinity])
		expect(matrix(adx, [])).toEqual(invalid);
	for (const signals of [
		[ema, ema],
		[ema, sell],
		[{ ...ema, side: "LONG" }],
		[{ strategyId: "unknown", side: "HOLD" }],
		Array(1),
		null as unknown as Signals,
	]) {
		expect(matrix(20, signals, [])).toEqual(invalid);
		expect(matrix(20, [ema], signals)).toEqual(invalid);
	}
	expect(matrix(20, [ema], [sell])).toEqual(invalid);
	expect(matrix(20, [], [ema])).toEqual(invalid);
});
