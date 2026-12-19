import { expect, it } from "vitest";
import {
	resolvePassiveAdmission,
	resolvePassiveReservation,
	verifyPassiveSettlement,
} from "./paper-passive-runtime.js";
import type { PassiveAdmissionInput } from "./paper-passive-runtime.types.js";

const input: PassiveAdmissionInput = {
	session: "s",
	cycleId: "c",
	decisionId: "d",
	order: {
		clientOrderId: "o",
		productId: "BTC",
		side: "BUY",
		quantity: 1,
		limitPrice: 100,
		decisionClose: 0,
		intervalMs: 300000,
		priorStop: null,
	},
	portfolio: { cash: 1000, averagePrice: 0, positionQuantity: 0 },
	mark: 99,
	feeBps: 6,
	makerFeeBps: 1,
	slippageBps: 2,
	approved: true,
	canTrade: true,
	availableExposure: 100,
	pending: false,
	allowShort: false,
};
it("PR1 refus si ordre concurrent, risque, permissions ou stop manquant", () => {
	expect(resolvePassiveAdmission(input).ok).toBe(true);
	for (const diff of [
		{ pending: true },
		{ approved: false },
		{ canTrade: false },
		{ availableExposure: 99 },
		{ makerFeeBps: NaN },
		{ portfolio: { cash: 999, positionQuantity: 1, averagePrice: 10 } },
	])
		expect(resolvePassiveAdmission({ ...input, ...diff }).ok).toBe(false);
});
it("PR4 réduction, inversion, exposition au pire prix et marque absente", () => {
	const r = (p: number, mark = 100) =>
		resolvePassiveReservation({
			currentQuantity: 2,
			projectedQuantity: p,
			mark,
			limitPrice: 200,
		});
	expect(r(1.8)?.additional).toBe(0);
	expect(r(-2)?.additional).toBe(200);
	expect(r(3)?.contribution).toBe(600);
	expect(r(3, NaN)).toBeNull();
});
it("PR2/4 preuve à T+D, prix, frais, session, solde absolu", () => {
	const portfolio = { cash: 899.99, positionQuantity: 1, averagePrice: 100.01 };
	const fill = {
		clientOrderId: "o",
		fillId: "paper:o:300000",
		exchangeOrderId: "paper:o",
		executedAt: 300000,
		price: 100,
		fee: 0.01,
		quantity: 1,
	};
	const proof = {
		session: "s",
		cycleId: "c",
		productId: "BTC",
		side: "BUY" as const,
		fill,
		portfolio,
	};
	const check = (p: typeof proof) =>
		verifyPassiveSettlement({
			admission: input,
			proof: p,
			expectedPortfolio: portfolio,
		}).ok;
	expect(check(proof)).toBe(true);
	for (const diff of [
		{ session: "z" },
		{ portfolio: input.portfolio },
		{ fill: { ...fill, executedAt: 1 } },
		{ fill: { ...fill, fee: 0 } },
		{ fill: { ...fill, price: 99 } },
	])
		expect(check({ ...proof, ...diff })).toBe(false);
});
