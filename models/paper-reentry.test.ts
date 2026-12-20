import { describe, expect, it } from "vitest";
import { resolvePaperReentry as decide } from "./paper-reentry.js";
import { filterPaperEntrySignals } from "./paper-signal-policy.js";

const hour = 3_600_000;
const closeAt = Date.UTC(2026, 11, 8, 12);
const fillAt = closeAt + 1;
const modes = ["C", "ALL_60", "STOP_60"] as const;

describe("P2.0m V1 — délai de réentrée", () => {
	it.each(modes)(
		"%s : mesure depuis le règlement, à la milliseconde de décision",
		(mode) => {
			expect(decide(mode, 0, null, null)).toBe("KEEP");
			expect(decide(mode, fillAt, null, null)).toBe("KEEP");
			for (const trade of [0, fillAt, Number.MAX_SAFE_INTEGER - hour - 1]) {
				for (const elapsed of [0, hour - 1, hour, hour + 1]) {
					const expected = mode === "C" || elapsed >= hour ? "KEEP" : "WAIT";
					expect(decide(mode, trade + elapsed, trade, trade)).toBe(expected);
				}
			}
			expect(decide(mode, closeAt + hour, fillAt, fillAt)).toBe(
				mode === "C" ? "KEEP" : "WAIT",
			);
		},
	);
	it("STOP_60 ne bloque ni les autres sorties ni un ancien stop encore récent", () => {
		for (const stop of [null, 0, fillAt - 1]) {
			expect(decide("C", fillAt + 1, fillAt, stop)).toBe("KEEP");
			expect(decide("ALL_60", fillAt + 1, fillAt, stop)).toBe("WAIT");
			expect(decide("STOP_60", fillAt + 1, fillAt, stop)).toBe("KEEP");
		}
	});
	it.each(modes)(
		"%s : rejette les dates non sûres, futures et les stops sans transaction correspondante",
		(mode) => {
			for (const bad of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
				expect(decide(mode, bad, null, null)).toBe("INVALID");
				expect(decide(mode, fillAt, bad, null)).toBe("INVALID");
				expect(decide(mode, fillAt, fillAt, bad)).toBe("INVALID");
			}
			expect(decide(mode, fillAt, null, 0)).toBe("INVALID");
			expect(decide(mode, closeAt, fillAt, null)).toBe("INVALID");
			expect(decide(mode, fillAt + 1, closeAt, fillAt)).toBe("INVALID");
			expect(decide(mode, closeAt, closeAt, fillAt)).toBe("INVALID");
		},
	);
	it("refuse les autres modes même sans historique", () => {
		for (const mode of ["", "ALL", "STOP_60+ALL_60", "stop_60"])
			expect(decide(mode, 0, null, null)).toBe("INVALID");
	});
	it("KEEP ne raccourcit ni les trois bougies ordinaires ni un délai de risque supérieur à une heure", () => {
		const bar = 300_000;
		const productId = "BTC-USD";
		const signal = {
			productId,
			strategyId: "ema-cross",
			side: "BUY",
			confidence: 0.8,
			suggestedSize: 1,
			reasonCode: "TEST",
		} as const;
		function entries(mode: string, elapsed: number, riskCooldownMs: number) {
			const triggeredAt = fillAt + elapsed;
			const kept = filterPaperEntrySignals({
				productId,
				timeframeMs: bar,
				triggeredAt,
				lastTradeAt: fillAt,
				riskCooldownMs,
				candles: [
					{
						start: triggeredAt - bar,
						open: 99,
						high: 100,
						low: 99,
						close: 100,
					},
				],
				indicators: { emaFast: 100, emaSlow: 100, rsi: 50, trendStrength: 25 },
				previousIndicators: null,
				signals: [signal],
			});
			return decide(mode, triggeredAt, fillAt, null) === "KEEP" ? kept : [];
		}
		for (const mode of modes) {
			expect(entries(mode, 3 * bar - 1, 0)).toHaveLength(0);
			expect(entries(mode, 3 * bar, 0)).toHaveLength(mode === "ALL_60" ? 0 : 1);
			expect(entries(mode, hour, hour + 1)).toHaveLength(0);
			expect(entries(mode, hour + 1, hour + 1)).toHaveLength(1);
		}
	});
});
