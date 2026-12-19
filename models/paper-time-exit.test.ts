import { expect, it } from "vitest";
import { resolvePaperTimeExit as decide } from "./paper-time-exit.js";

const base = {
	mode: "LOSS_AT_15M" as const,
	intervalMs: 300000,
	enteredAt: 300000,
	closeAt: 1200000,
	positionQuantity: 1,
	averagePrice: 100,
	close: 100,
	feeBps: 6,
	slippageBps: 2,
	pending: false,
	existingExit: false,
};
it.each([1, -1])(
	"V1 — strict net loss at the exact fill anniversary (%i)",
	(positionQuantity) => {
		const x = { ...base, positionQuantity };
		const averagePrice =
			100 * (1 - positionQuantity * 0.0002) * (1 - positionQuantity * 0.0006);
		expect(decide(x)).toBe("PAPER_TIME_EXIT");
		expect(decide({ ...x, averagePrice })).toBe("KEEP");
		expect(decide({ ...x, averagePrice, close: 100 + positionQuantity })).toBe(
			"KEEP",
		);
		expect(decide({ ...x, averagePrice, close: 100 - positionQuantity })).toBe(
			"PAPER_TIME_EXIT",
		);
		for (const enteredAt of [299999, 300001, 600000, 0])
			expect(decide({ ...x, enteredAt })).toBe("KEEP");
	},
);
it("V1 — OFF, flat and invalid inputs", () => {
	expect(decide({ ...base, mode: "OFF" })).toBe("KEEP");
	expect(
		decide({ ...base, positionQuantity: 0, enteredAt: null, averagePrice: 0 }),
	).toBe("KEEP");
	for (const patch of [
		{ intervalMs: 60000 },
		{ enteredAt: null },
		{ enteredAt: 1500000 },
		{ closeAt: 1200001 },
		{ positionQuantity: NaN },
		{ averagePrice: 0 },
		{ close: Infinity },
		{ feeBps: 10000 },
		{ slippageBps: -1 },
	])
		expect(decide({ ...base, ...patch })).toBe("INVALID_TIME_EXIT");
});
it("V2 — existing reduction, pending order and re-entry take precedence", () => {
	for (const patch of [
		{ pending: true },
		{ existingExit: true },
		{ enteredAt: base.closeAt },
	])
		expect(decide({ ...base, ...patch })).toBe("KEEP");
});
