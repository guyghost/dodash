import { expect, it } from "vitest";
import { resolvePaperReplayPriorStop as resolve } from "./paper-replay-prior-stop.js";

const parent = {
	clientOrderId: "a",
	productId: "BTC",
	side: "SELL",
	quantity: 0.2,
	limitPrice: 105,
	intervalMs: 300000,
	decisionClose: 600000,
	priorStop: { side: "LONG", stopLossPrice: 99 },
} as const;
const input = {
	mode: "STOP_FIRST",
	resolution: { kind: "CANCEL", reason: "PRIOR_STOP" },
	parent,
	positionQuantity: 3,
} as const;
it("PS1 réduit la position réelle, et non la quantité du parent, sans inversion", () => {
	expect(resolve(input)).toEqual({
		kind: "REDUCE",
		intent: {
			decisionId: "prior-stop:a",
			side: "SELL",
			quantity: 3,
			type: "MARKET",
			limitPrice: null,
		},
	});
	expect(
		resolve({
			...input,
			parent: {
				...parent,
				side: "BUY",
				priorStop: { side: "SHORT", stopLossPrice: 110 },
			},
			positionQuantity: -2,
		}),
	).toMatchObject({ kind: "REDUCE", intent: { side: "BUY", quantity: 2 } });
});
it("PS1 conserve le témoin et les cycles sans annulation", () => {
	expect(resolve({ ...input, mode: "EVALUATE_ALWAYS" }).kind).toBe("EVALUATE");
	for (const resolution of [
		null,
		{ kind: "EXPIRE", reason: "LIMIT_NOT_CROSSED" },
		{ kind: "FILL", price: 105, effectiveAt: 900000 },
	] as const)
		expect(resolve({ ...input, resolution }).kind).toBe("EVALUATE");
});
it("PS1 échoue fermé sans parent cohérent ou position réductible", () => {
	for (const positionQuantity of [0, -1, NaN, Infinity])
		expect(resolve({ ...input, positionQuantity }).kind).toBe(
			"INVALID_PRIOR_STOP",
		);
	for (const bad of [
		null,
		{ ...parent, clientOrderId: "" },
		{ ...parent, priorStop: null },
	])
		expect(resolve({ ...input, parent: bad }).kind).toBe("INVALID_PRIOR_STOP");
});
