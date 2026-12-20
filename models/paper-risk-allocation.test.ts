import { describe, expect, it } from "vitest";
import { resolvePaperRiskAllocation as resolve } from "./paper-risk-allocation.js";
import {
	computePaperRiskBasedAllocationBounds as ordinary,
	type PaperRiskBoundsInput,
} from "./paper-signal-policy.js";

const input = Object.freeze({
	cash: 10_000,
	lastClose: 100,
	positionQuantity: 0,
	atr: 0.1,
	allowPaperShort: true,
	maxDecisionNotional: 2500,
	risk: Object.freeze({ stopLossBps: 50, atrStopLossMultiple: 1.8 }),
});
const costs = Object.freeze({ makerFeeBps: 1, feeBps: 6, slippageBps: 2 });
const zero = { makerFeeBps: 0, feeBps: 0, slippageBps: 0 };
function bounds(
	mode: string,
	x: PaperRiskBoundsInput = input,
	broker: typeof zero = costs,
) {
	const result = resolve(mode, x, broker);
	if (result === "INVALID") throw Error(result);
	return result;
}

describe("P2.0n V1 — plafonnement avant allocation MAX", () => {
	it("reproduit C et ne change ni les réductions ni le collatéral short", () => {
		expect(bounds("C")).toEqual(ordinary(input));
		for (const positionQuantity of [-25, 25]) {
			const held = {
				...input,
				positionQuantity,
				atr: 0,
				riskBudgetSizing: false,
			};
			for (const mode of ["C", "NET_STOP", "NET_BUFFER"])
				expect(bounds(mode, held)).toEqual(ordinary(held));
		}
	});
	it("retient le LONG si le coût maker élargit le stop fixe et le SHORT si la sortie coûte davantage", () => {
		// Commission d’entrée déjà dans la base : 101 LONG, 99 SHORT.
		expect(
			bounds("NET_STOP", input, { ...zero, makerFeeBps: 100 })
				.effectiveMaxDecisionNotional,
		).toBeCloseTo(600 / 0.505, 9);
		// Sorties à 99,5 et 100,5 : le rachat SHORT supporte la commission la plus forte.
		expect(
			bounds("NET_STOP", input, { ...zero, feeBps: 100 })
				.effectiveMaxDecisionNotional,
		).toBeCloseTo(600 / (0.5 + 1.005), 9);
	});
	it.each(["NET_STOP", "NET_BUFFER"])(
		"%s : réconcilie par les flux nets les deux sens, coûts, marge et budgets",
		(mode) => {
			for (const atr of [0.1, 1])
				for (const cash of [1000, 10000]) {
					const x = Object.freeze({
						...input,
						atr,
						cash,
						riskBudgetSizing: true,
					});
					const before = structuredClone({ x, costs });
					const result = bounds(mode, x);
					const margin = mode === "NET_BUFFER" ? atr : 0;
					const longStop = 100.01 - (atr === 1 ? 1.8 : 0.50005) - margin;
					const shortStop = 99.99 + (atr === 1 ? 1.8 : 0.49995) + margin;
					const longLoss = 100.01 - longStop * 0.9998 * 0.9994;
					const shortLoss = shortStop * 1.0002 * 1.0006 - 99.99;
					const quantity = result.effectiveMaxDecisionNotional / 100;
					const budget = cash === 1000 ? 2 : 6;
					expect(
						Math.max(longLoss * quantity, shortLoss * quantity),
					).toBeCloseTo(budget, 10);
					expect(result.freeCollateral).toBe(cash);
					expect(result.effectiveMaxDecisionNotional).toBeLessThanOrEqual(
						ordinary(x).effectiveMaxDecisionNotional,
					);
					expect({ x, costs }).toEqual(before);
				}
		},
	);
	it("sans coûts garde le plafond ordinaire et ne relève jamais une limite plus basse", () => {
		expect(
			bounds("NET_STOP", input, zero).effectiveMaxDecisionNotional,
		).toBeCloseTo(1200, 9);
		expect(
			bounds("NET_BUFFER", input, zero).effectiveMaxDecisionNotional,
		).toBeCloseTo(1000, 9);
		const capped = { ...input, maxDecisionNotional: 100 };
		for (const mode of ["NET_STOP", "NET_BUFFER"])
			expect(bounds(mode, capped)).toEqual(ordinary(capped));
	});
	it("refuse les modes étrangers même en position", () => {
		for (const mode of ["", "B", "NET_STOP+NET_BUFFER"])
			for (const positionQuantity of [0, 1])
				expect(resolve(mode, { ...input, positionQuantity }, costs)).toBe(
					"INVALID",
				);
	});
	it.each(["NET_STOP", "NET_BUFFER"])(
		"%s : rejette les ouvertures incohérentes et les coûts hors domaine",
		(mode) => {
			for (const patch of [
				{ allowPaperShort: false },
				{ riskBudgetSizing: false },
				{ policy: { riskBudgetEquityRatio: 0.01 } },
				{ policy: { syntheticPassiveHalfSpreadBps: 1 } },
				{ policy: { atrAdaptiveMode: true } },
				{ risk: { ...input.risk, stopLossBps: 51 } },
				{ risk: { ...input.risk, atrStopLossMultiple: 2 } },
				{ positionQuantity: NaN },
				{ atr: 60 },
				{ lastClose: Number.MIN_VALUE },
				{ lastClose: Number.MAX_VALUE },
			])
				expect(resolve(mode, { ...input, ...patch }, costs)).toBe("INVALID");
			for (const key of ["cash", "lastClose", "maxDecisionNotional", "atr"])
				for (const bad of [0, -1, NaN, Infinity])
					expect(resolve(mode, { ...input, [key]: bad }, costs)).toBe(
						"INVALID",
					);
			for (const key of Object.keys(costs))
				for (const bad of [-1, NaN, Infinity, 10_000])
					expect(resolve(mode, input, { ...costs, [key]: bad })).toBe(
						"INVALID",
					);
		},
	);
	it("la marge ne peut rendre négatif le prix du stop simulé", () => {
		const large = { ...input, atr: 40 };
		expect(resolve("NET_STOP", large, costs)).not.toBe("INVALID");
		expect(resolve("NET_BUFFER", large, costs)).toBe("INVALID");
	});
});
