import { expect, test } from "vitest";
import { abcDifference, abcLedger } from "./paper-abc-report.mjs";

const fill = (clientOrderId, price = 100) => ({
	clientOrderId,
	outcome: "FILLED",
	price,
	executedAt: 300000,
});
const row = (productId, positionQuantity, realizedPnl, ...settlements) => ({
	productId,
	positionQuantity,
	realizedPnl,
	settlements,
});
const entries = new Map([
	["X:x", { side: "BUY", strategyIds: ["breakout"] }],
	["Y:y", { side: "SELL", strategyIds: ["ema-cross"] }],
]);
const base = {
	shortEntry: "NO_SOLO_BREAKOUT_SHORT",
	byProduct: { X: { unrealized: 2 }, Y: { unrealized: -3 } },
	portfolio: { pnl: -1, closed: 0, open: 2 },
};
test("V3 — preserve open LONG/SHORT, ignore pending and expired limits, reconcile a same-row round trip", () => {
	const open = abcLedger(
		[
			row("X", 1, 0, fill("x")),
			row("Y", -1, 0, fill("y")),
			{ ...row("X", 1, 0, { outcome: "EXPIRED" }), dueAt: 900000 },
		],
		entries,
		base,
	);
	expect([...open.values()].map((t) => [t.side, t.pnl, t.closed])).toEqual([
		["LONG", 2, false],
		["SHORT", -3, false],
	]);
	const closed = abcLedger(
		[
			row("X", 0, 4, fill("x"), fill("close", 106)),
			row("Y", -1, 0, fill("y", 99)),
		],
		entries,
		{ ...base, portfolio: { pnl: 1, closed: 1, open: 1 } },
	);
	const m = { fees: 1, maxDrawdown: 0, meanGrossExposure: 0.1 };
	const diff = abcDifference({ ...m, pnl: -1 }, { ...m, pnl: 1 }, open, closed);
	expect(diff.groups).toEqual({
		common: { count: 1, delta: 2 },
		lost: { count: 1, delta: 3 },
		added: { count: 1, delta: -3 },
	});
	expect(diff.topThreeShareOfAbsoluteChanges).toBe(1);
	expect(
		abcDifference({ ...m, pnl: 1 }, { ...m, pnl: 1 }, closed, closed)
			.topThreeShareOfAbsoluteChanges,
	).toBeNull();
	expect(() => abcLedger([row("X", 1, 0, fill("x"))], entries, base)).toThrow(
		"BALANCE",
	);
});
test("V2 — reject a solo breakout short in either filtered ledger, even if still open", () => {
	const wrong = new Map([["Y:y", { side: "SELL", strategyIds: ["breakout"] }]]);
	expect(() => abcLedger([row("Y", -1, 0, fill("y"))], wrong, base)).toThrow(
		"VETO",
	);
});
