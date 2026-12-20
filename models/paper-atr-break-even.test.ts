import { describe, expect, it } from "vitest";
import { resolvePaperAtrBreakEven as decide } from "./paper-atr-break-even.js";
import { resolvePaperBreakEven } from "./paper-break-even.js";

const bar = 300_000;
function fixture(sign: number) {
	const protection = Object.freeze({
		side: sign > 0 ? ("LONG" as const) : ("SHORT" as const),
		enteredAt: bar,
		averagePrice: 100,
		extremePrice: 100 + sign * 2,
		stopLossPrice: 100 - sign * 2,
		takeProfitPrice: 100 + sign * 5,
	});
	return Object.freeze({
		mode: "NET_AT_CLOSE" as const,
		protection,
		positionQuantity: sign,
		averagePrice: 100,
		lastTradeAt: bar,
		close: 100 + sign,
		closeAt: 2 * bar,
		intervalMs: bar,
		feeBps: 6,
		slippageBps: 2,
		pending: false,
	});
}
const invalid = { kind: "INVALID_BREAK_EVEN" },
	keep = { kind: "KEEP" };

describe.each([1, -1])("P2.0l V1 — position %i", (sign) => {
	const input = fixture(sign);
	const equilibrium = 100 / ((1 - sign * 0.0002) * (1 - sign * 0.0006));
	it("déclenche à un ATR inclus, indépendamment du seuil fixe et des mèches", () => {
		const before = structuredClone(input);
		for (const atr of [0.25, 1]) {
			const close = 100 + sign * atr;
			expect(
				decide("ATR_1", { ...input, close: close - sign * 0.00001 }, atr),
			).toEqual(keep);
			for (const price of [close, close + sign * 0.00001]) {
				const result = decide("ATR_1", { ...input, close: price }, atr);
				expect(result).toEqual({
					kind: "TIGHTEN",
					protection: { ...input.protection, stopLossPrice: equilibrium },
				});
			}
		}
		expect(input).toEqual(before);
	});
	it("exige le franchissement strict du prix net, sans doubler les frais d’entrée", () => {
		expect(decide("ATR_1", { ...input, close: equilibrium }, 0.01)).toEqual(
			keep,
		);
		expect(
			decide("ATR_1", { ...input, close: equilibrium + sign * 0.000001 }, 0.01)
				.kind,
		).toBe("TIGHTEN");
		expect(decide("ATR_1", { ...input, feeBps: 150 }, 1)).toEqual(keep);
		expect(decide("ATR_1", { ...input, feeBps: 0, slippageBps: 0 }, 1)).toEqual(
			{
				kind: "TIGHTEN",
				protection: { ...input.protection, stopLossPrice: 100 },
			},
		);
	});
	it("exclut entrée, bougie partielle, attente, position fermée et stop égal ou meilleur", () => {
		for (const patch of [
			{ closeAt: bar },
			{ pending: true },
			{ positionQuantity: 0, averagePrice: 0, protection: null },
			{
				lastTradeAt: bar + 1,
				protection: { ...input.protection, enteredAt: bar + 1 },
			},
			...[equilibrium, equilibrium + sign * 0.1].map((stopLossPrice) => ({
				protection: { ...input.protection, stopLossPrice },
			})),
		])
			expect(decide("ATR_1", { ...input, ...patch }, 1)).toEqual(keep);
	});
	it("refuse grille, coûts, prix et protection incohérents avant toute exclusion", () => {
		for (const patch of [
			{ intervalMs: 60_000 },
			{ closeAt: bar + 1 },
			{ closeAt: 0 },
			{ close: 0 },
			{ close: Infinity },
			{ averagePrice: NaN },
			{ averagePrice: 101 },
			{ feeBps: -1 },
			{ feeBps: NaN },
			{ slippageBps: 10_000 },
			{ positionQuantity: -sign },
			{ positionQuantity: 0 },
			{ positionQuantity: Infinity },
			{ lastTradeAt: 0 },
			{ protection: null },
			{ protection: { ...input.protection, stopLossPrice: 0 } },
		])
			expect(decide("ATR_1", { ...input, pending: true, ...patch }, 1)).toEqual(
				invalid,
			);
	});
	it("FIXED_45 reproduit P1.5a sans utiliser l’ATR", () => {
		const threshold = 100 * (sign > 0 ? 1.0045 : 0.9955);
		for (const patch of [
			{ close: threshold },
			{ close: threshold - sign * 0.00001 },
			{ pending: true },
			{ closeAt: bar },
			{ feeBps: -1 },
			{ lastTradeAt: 0 },
			{ protection: null },
		]) {
			const sample = { ...input, ...patch };
			expect(decide("FIXED_45", sample, NaN)).toEqual(
				resolvePaperBreakEven(sample),
			);
		}
		expect(decide("FIXED_45", { ...input, close: threshold }, 1).kind).toBe(
			"TIGHTEN",
		);
		expect(decide("ATR_1", { ...input, close: threshold }, 1)).toEqual(keep);
	});
});

it("V1 — refuse mode inconnu, diagnostic désactivé, ATR invalide et débordement du seuil", () => {
	const x = fixture(1);
	for (const mode of ["C", "OFF", "ATR_2", ""])
		expect(decide(mode, x, 1)).toEqual(invalid);
	for (const mode of ["ATR_1", "FIXED_45"])
		expect(decide(mode, { ...x, mode: "OFF" }, 1)).toEqual(invalid);
	for (const atr of [0, -1, NaN, Infinity])
		expect(decide("ATR_1", x, atr)).toEqual(invalid);
	const averagePrice = 1e308;
	expect(
		decide(
			"ATR_1",
			{
				...x,
				averagePrice,
				close: averagePrice,
				protection: {
					...x.protection,
					averagePrice,
					extremePrice: averagePrice,
					takeProfitPrice: 1.1e308,
				},
			},
			1e308,
		),
	).toEqual(invalid);
});
