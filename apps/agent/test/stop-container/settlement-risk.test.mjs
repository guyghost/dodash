import { expect, it } from "vitest";
import { checkSettlementRisk, passiveEvidence } from "./settlement-risk.mjs";

// A compact book with deliberately distinct notionals and daily losses.
function fixture() {
	const closeAt = 1798028100000,
		slotAt = closeAt + 300000;
	const book = { arm: "C", revision: 15, closeAt, pockets: {}, exposure: {} };
	const exits = [],
		balances = [];
	for (const [productId, mark, positionQuantity, dailyPnl, stop] of [
		["BTC-USD", 80000, 0, 0, null],
		["ETH-USD", 2400, 0.3, -1, 2370],
		["SOL-USD", 160, 0, -6, null],
		["XRP-USD", 2.5, 300, -2, 2.4],
	]) {
		const exposure = positionQuantity * mark,
			enteredAt = stop ? closeAt : null;
		book.exposure[productId] = exposure;
		balances.push({ productId, mark, positionQuantity, dailyPnl, exposure });
		book.pockets[productId] = {
			productId,
			portfolio: {
				cash: 9000,
				positionQuantity,
				averagePrice: stop ? mark : 0,
			},
			protection: stop
				? { side: "LONG", enteredAt, stopLossPrice: stop }
				: null,
			pending: null,
			enteredAt,
			previousMark: { price: mark, candleClosedAt: closeAt },
			lastDailyPnl: dailyPnl,
		};
		if (stop)
			exits.push({
				productId,
				revision: 15,
				generation: 1,
				slotAt,
				bookAt: slotAt + 5,
				receivedAt: slotAt + (productId === "ETH-USD" ? 30 : 40),
				side: "LONG",
				quantity: positionQuantity,
				enteredAt,
				stop,
				vwap: stop,
			});
	}
	return { book, exits, balances };
}
it("cancels the synthetic ETH parent before the sale even when its buy limit was touched", () => {
	const { book, exits } = fixture();
	const original = structuredClone(book);
	expect(passiveEvidence("NONE", book, exits)).toEqual({
		decision: "NONE",
		reserved: 0,
	});
	const p = passiveEvidence("PRIOR_STOP", book, exits);
	expect(p).toMatchObject({
		decision: "CANCEL",
		state: "cancelled",
		resolution: { kind: "CANCEL", reason: "PRIOR_STOP" },
		order: {
			productId: "ETH-USD",
			side: "BUY",
			priorStop: { stopLossPrice: 2370 },
		},
		enteredAt: book.closeAt,
		reserved: 0,
		released: 24,
		intent: {
			type: "MARKET",
			side: "SELL",
			quantity: 0.3,
			decisionId: `prior-stop:${p.parentId}`,
		},
	});
	expect(p.observation.candle.low).toBeLessThan(p.order.limitPrice);
	expect(p.observedAt).toBe(p.order.decisionClose + p.order.intervalMs);
	expect(p.observedAt).toBeLessThan(exits[0].receivedAt);
	expect(passiveEvidence("PRIOR_STOP", book, exits.toReversed())).toEqual(p);
	expect(book).toEqual(original);
});
it("keeps a flat BTC parent pending and proves its headroom impact with one identical SOL proposal", () => {
	const { book, exits, balances } = fixture();
	const p = passiveEvidence("RETAINED", book, exits);
	expect(p).toMatchObject({
		state: "pending",
		decision: "RETAIN",
		resolution: { kind: "WAIT" },
		reserved: 800,
		order: { productId: "BTC-USD", priorStop: null },
		headroom: { proposal: 18130, free: true, held: false },
	});
	expect(p.observedAt).toBeLessThan(p.order.decisionClose + p.order.intervalMs);
	expect(checkSettlementRisk(balances, false, p.reserved)).toEqual({
		exposure: 2270,
		dailyPnl: -9,
		under: true,
		over: false,
		loss: false,
	});
	expect(book.pockets["BTC-USD"].portfolio.positionQuantity).toBe(0);
});
it.each([
	["AMBIGUOUS", "failed", "FAIL"],
	["FILLED", "filled", "FILL"],
	["EXPIRED", "expired", "EXPIRE"],
])(
	"blocks %s without releasing funds or issuing a reduction",
	(variant, state, kind) => {
		const { book, exits, balances } = fixture();
		const p = passiveEvidence(variant, book, exits);
		expect(p).toMatchObject({
			state,
			decision: "BLOCK",
			resolution: { kind },
			reserved: 24,
		});
		expect(p).not.toHaveProperty("released");
		expect(p).not.toHaveProperty("intent");
		expect(checkSettlementRisk(balances, true)).toEqual({
			exposure: 1470,
			dailyPnl: -9,
			under: false,
			over: false,
			loss: false,
		});
	},
);
it.each([
	(f) => f.exits.pop(),
	(f) => f.exits[0].quantity++,
	(f) => f.exits[0].receivedAt++,
	(f) => f.exits[1].enteredAt++,
	(f) => f.book.pockets["ETH-USD"].protection.stopLossPrice++,
	(f) => {
		f.book.pockets["BTC-USD"].pending = {};
	},
	(f) => {
		f.book.pockets["ETH-USD"].portfolio.cash = 0;
	},
])("refuses mismatched, pending or inadmissible evidence %#", (change) => {
	const f = fixture();
	change(f);
	expect(passiveEvidence("PRIOR_STOP", f.book, f.exits)).toEqual({
		decision: "BLOCK",
		reserved: null,
	});
});
it("uses all daily reports and isolates each gross, loss and kill-switch probe", () => {
	const { balances } = fixture();
	const original = structuredClone(balances);
	expect(checkSettlementRisk(balances.toReversed(), false)).toEqual({
		exposure: 1470,
		dailyPnl: -9,
		under: true,
		over: false,
		loss: false,
	});
	expect(balances).toEqual(original);
	balances[2].dailyPnl = -997;
	expect(checkSettlementRisk(balances, false)).toEqual({
		exposure: 1470,
		dailyPnl: -1000,
		under: false,
		over: false,
		loss: false,
	});
});
it("rejects invalid reservation, missing, duplicate and unmarked reports", () => {
	const { balances } = fixture();
	for (const n of [NaN, -1, Infinity, null])
		expect(() => checkSettlementRisk(balances, false, n)).toThrow(
			"INVALID_RISK",
		);
	expect(() => checkSettlementRisk(balances.slice(1), false)).toThrow(
		"INVALID_RISK",
	);
	expect(() =>
		checkSettlementRisk(balances.with(0, balances[1]), false),
	).toThrow("INVALID_RISK");
	balances[1].exposure = 0;
	expect(() => checkSettlementRisk(balances, false)).toThrow("INVALID_RISK");
});
