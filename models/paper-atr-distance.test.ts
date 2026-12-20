import { describe, expect, it } from "vitest";
import { resolvePaperAtrDistance as resolve } from "./paper-atr-distance.js";
import {
	DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS as defaults,
	type PaperPositionProtection,
	resolvePaperPositionProtection,
} from "./paper-position-protection.js";

const baseline = Object.freeze({ atrAdaptiveTrailing: true });
const modes = ["C", "TIGHT", "WIDE"] as const;

it("V1 — conserve le témoin et ne modifie que les deux distances, implicites ou explicites", () => {
	for (const options of [
		baseline,
		Object.freeze({ ...defaults, ...baseline }),
	]) {
		expect(resolve("C", options)).toBe(options);
		expect(resolve("TIGHT", options)).toEqual({
			...options,
			trailAtrMultTier1MultiMinute: 1,
			trailAtrMultTier2MultiMinute: 0.8,
		});
		expect(resolve("WIDE", options)).toEqual({
			...options,
			trailAtrMultTier1MultiMinute: 1.5,
			trailAtrMultTier2MultiMinute: 1.2,
		});
	}
});

it("V1 — refuse les modes inconnus, le suivi inactif et les distances étrangères même pour C", () => {
	for (const mode of ["", "A", "tight", "TIGHT+WIDE"])
		expect(resolve(mode, baseline)).toBe("INVALID");
	for (const mode of modes) {
		for (const input of [
			undefined,
			{},
			defaults,
			{ ...baseline, trailAtrMultTier1MultiMinute: 1 },
			{ ...baseline, trailAtrMultTier2MultiMinute: 1.2 },
			{ ...baseline, trailAtrMultTier2MultiMinute: NaN },
		])
			expect(resolve(mode, input)).toBe("INVALID");
	}
});

describe.each(["LONG", "SHORT"])("V1 — protection %s", (side) => {
	const sign = side === "LONG" ? 1 : -1;
	function protect(
		mode: string,
		gain: number,
		atr = 1,
		previous: PaperPositionProtection | null = null,
	) {
		const options = resolve(mode, baseline);
		if (options === "INVALID") throw Error(mode);
		const extreme = 100 + sign * gain;
		const result = resolvePaperPositionProtection(previous, {
			options,
			positionQuantity: sign,
			averagePrice: 100,
			enteredAt: 0,
			timeframeMs: 300_000,
			atr,
			risk: {
				stopLossBps: 50,
				takeProfitBps: 150,
				atrStopLossMultiple: 1.8,
				atrTakeProfitMultiple: 3.5,
			},
			candles: [
				{
					start: previous ? 300_000 : 0,
					high: Math.max(previous?.extremePrice ?? 100, extreme),
					low: Math.min(previous?.extremePrice ?? 100, extreme),
					close: extreme,
				},
			],
		});
		if (!result) throw Error("Protection absente");
		return result;
	}
	it("préserve le stop initial, la cible et le seuil d’activation", () => {
		for (const mode of modes) {
			const initial = protect(mode, 0);
			expect(initial.stopLossPrice).toBeCloseTo(100 - sign * 1.8, 10);
			expect(initial.takeProfitPrice).toBeCloseTo(100 + sign * 3.5, 10);
			expect(protect(mode, 1.79).stopLossPrice).toBe(initial.stopLossPrice);
			expect(protect(mode, 3).takeProfitPrice).toBe(initial.takeProfitPrice);
		}
	});
	it.each([
		["C", 1.25, 1],
		["TIGHT", 1, 0.8],
		["WIDE", 1.5, 1.2],
	] as const)(
		"%s : applique les deux paliers ATR sans changer le sens",
		(mode, first, second) => {
			expect(protect(mode, 2.25).stopLossPrice).toBeCloseTo(
				100 + sign * (2.25 - first),
				10,
			);
			expect(protect(mode, 3).stopLossPrice).toBeCloseTo(
				100 + sign * (3 - second),
				10,
			);
		},
	);
	it("respecte les planchers de distance et de gain", () => {
		for (const mode of modes) {
			expect(protect(mode, 0.7, 0.1).stopLossPrice).toBeCloseTo(
				(100 + sign * 0.7) * (1 - sign * 0.0032),
				10,
			);
			expect(protect(mode, 1, 0.1).stopLossPrice).toBeCloseTo(
				(100 + sign) * (1 - sign * 0.0025),
				10,
			);
		}
		expect(protect("WIDE", 1.9).stopLossPrice).toBeCloseTo(
			100 + sign * 0.5,
			10,
		);
	});
	it("ne desserre pas le stop acquis quand la volatilité augmente", () => {
		for (const mode of modes) {
			const acquired = protect(mode, 3);
			const later = protect(mode, 2.5, 1.1, acquired);
			expect(later.stopLossPrice).toBe(acquired.stopLossPrice);
			expect(later.takeProfitPrice).toBe(acquired.takeProfitPrice);
		}
	});
});
