import { expect, it } from "vitest";
import {
	resolveP7PaperLimits as decide,
	openP7PaperDay,
} from "./p7-paper-limits.js";

const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const closeAt = Date.UTC(2025, 0, 2);
function fixture(loss = 0, at = closeAt) {
	const marks = products.map((productId) => ({
		productId,
		closeAt: at,
		previousCloseAt: at - 86400000,
		cash: 1000,
		positionQuantity: 1,
		close: 100,
		previousClose: 100 + loss / 4,
	}));
	return {
		products,
		marks,
		closeAt: at,
		killSwitch: false,
		committed: [],
		proposedBuy: { productId: "BTC-USD", quantity: 1, price: 101, fee: 1 },
	};
}
it("V1 — complete synchronized valuation before first BTC order, independent of mark order", () => {
	const input = fixture(2500);
	expect(openP7PaperDay(input)).toMatchObject({
		pnl: -2500,
		equity: 4400,
		gross: 400,
	});
	expect(decide({ ...input, marks: input.marks.slice().reverse() })).toBe(
		"CONSOLIDATED_DAILY_LOSS_LIMIT",
	);
	for (const marks of [
		input.marks.slice(1),
		[...input.marks.slice(0, 3), input.marks[0]!],
	])
		expect(decide({ ...input, marks })).toBe("INVALID_SNAPSHOT");
	for (const patch of [
		{ closeAt: closeAt - 1 },
		{ previousCloseAt: closeAt },
		{ previousClose: 0 },
		{ close: NaN },
		{ cash: -1 },
		{ positionQuantity: -1 },
		{ positionQuantity: 0, cash: 0 },
		{ close: Infinity },
	]) {
		const marks = input.marks.map((m, i) => (i === 3 ? { ...m, ...patch } : m));
		expect(decide({ ...input, marks })).toBe("INVALID_SNAPSHOT");
	}
	expect(decide(fixture(0, closeAt + 1))).toBe("INVALID_SNAPSHOT");
});
it("V2 — daily equality, earlier fees plus slippage once, next day starts clean", () => {
	expect(decide(fixture(2499.99))).toBe("ALLOW");
	expect(decide(fixture(2500.01))).toBe("CONSOLIDATED_DAILY_LOSS_LIMIT");
	const input = fixture(2498);
	const fill = { ...input.proposedBuy, side: "BUY" as const, closeAt };
	const eth = {
		...input,
		proposedBuy: { ...input.proposedBuy, productId: "ETH-USD" },
		committed: [fill],
	};
	expect(decide(eth)).toBe("CONSOLIDATED_DAILY_LOSS_LIMIT");
	expect(decide({ ...eth, committed: [{ ...fill, fee: 0.99 }] })).toBe("ALLOW");
	expect(decide({ ...eth, committed: [fill, fill] })).toBe("INVALID_SNAPSHOT");
	expect(decide({ ...eth, committed: [{ ...fill, closeAt: 0 }] })).toBe(
		"INVALID_SNAPSHOT",
	);
	expect(decide(fixture(0, closeAt + 86400000))).toBe("ALLOW");
});
it("V2 — recognized reduction, no inversion, no bypass of kill switch", () => {
	const input = fixture(2498);
	const sale = {
		...input.proposedBuy,
		side: "SELL" as const,
		price: 99,
		closeAt,
	};
	const eth = {
		...input,
		proposedBuy: { ...input.proposedBuy, productId: "ETH-USD" },
		committed: [sale],
	};
	expect(decide(eth)).toBe("CONSOLIDATED_DAILY_LOSS_LIMIT");
	expect(decide({ ...eth, committed: [{ ...sale, quantity: 1.1 }] })).toBe(
		"INVALID_SNAPSHOT",
	);
	expect(decide({ ...eth, killSwitch: true, marks: [] })).toBe("KILL_SWITCH");
});
it("V2 — no borrowing across sleeves, full local cash including costs is admissible", () => {
	const input = fixture();
	const proposedBuy = { ...input.proposedBuy, price: 111, quantity: 9 };
	expect(decide({ ...input, proposedBuy })).toBe("ALLOW");
	expect(decide({ ...input, proposedBuy: { ...proposedBuy, fee: 1.01 } })).toBe(
		"LOCAL_EQUITY_LIMIT",
	);
	expect(decide({ ...input, proposedBuy: { ...proposedBuy, fee: NaN } })).toBe(
		"INVALID_SNAPSHOT",
	);
});
