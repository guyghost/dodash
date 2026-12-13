import { describe, expect, it } from "vitest";
import {
	resolvePassiveOrder,
	type PassiveObservation,
	type PassiveOrder,
} from "./paper-passive-order.js";

const order: PassiveOrder = {
	clientOrderId: "order-1",
	productId: "BTC-USD",
	side: "BUY",
	quantity: 2,
	limitPrice: 100,
	decisionClose: 1_800_000,
	intervalMs: 300_000,
	priorStop: null,
};
const due = order.decisionClose + order.intervalMs;
const candle = {
	productId: order.productId,
	intervalMs: order.intervalMs,
	start: order.decisionClose,
	open: 101,
	high: 102,
	low: 99,
	close: 100,
};
const unique = (
	overrides: Partial<typeof candle> = {},
): PassiveObservation => ({
	kind: "UNIQUE",
	candle: { ...candle, ...overrides },
});

describe("resolvePassiveOrder", () => {
	// PP2. Three independent misses from the 2026-12-13 paper capture.
	it.each([
		{
			productId: "XRP-USD",
			side: "SELL",
			limitPrice: 0.78205,
			start: 1_797_099_300_000,
			ohlc: { open: 0.78204, high: 0.78204, low: 0.7792, close: 0.77954 },
		},
		{
			productId: "XRP-USD",
			side: "BUY",
			limitPrice: 0.78043,
			start: 1_797_109_500_000,
			ohlc: { open: 0.78062, high: 0.78128, low: 0.78062, close: 0.78091 },
		},
		{
			productId: "SOL-USD",
			side: "BUY",
			limitPrice: 58.174,
			start: 1_797_147_300_000,
			ohlc: { open: 58.183, high: 58.244, low: 58.179, close: 58.233 },
		},
	] as const)(
		"expires the untraded $productId $side limit at $limitPrice",
		({ productId, side, limitPrice, start, ohlc }) => {
			const result = resolvePassiveOrder(
				{ ...order, productId, side, limitPrice, decisionClose: start },
				unique({ productId, start, ...ohlc }),
				start + order.intervalMs,
			);
			expect(result).toEqual({ kind: "EXPIRE", reason: "LIMIT_NOT_CROSSED" });
		},
	);

	it("does not read the next candle one millisecond before close", () => {
		const early: PassiveObservation = {
			kind: "UNIQUE",
			get candle(): typeof candle {
				throw new Error("Look-ahead");
			},
		};
		expect(resolvePassiveOrder(order, early, due - 1)).toEqual({
			kind: "WAIT",
		});
	});

	it.each([
		["BUY", 99],
		["SELL", 102],
		["BUY", 110],
		["SELL", 90],
	] as const)(
		"settles %s at the limit %s on a touch or favorable gap",
		(side, limitPrice) => {
			const request = { ...order, side, limitPrice };
			const fill = { kind: "FILL", price: limitPrice, effectiveAt: due };
			expect(resolvePassiveOrder(request, unique(), due)).toEqual(fill);
			expect(
				resolvePassiveOrder(request, unique(), due + order.intervalMs),
			).toEqual(fill);
		},
	);

	it("distinguishes an absent candle from conflicting observations at expiry", () => {
		expect(resolvePassiveOrder(order, { kind: "MISSING" }, due)).toEqual({
			kind: "FAIL",
			reason: "MISSING_EXECUTION_CANDLE",
		});
		expect(resolvePassiveOrder(order, { kind: "AMBIGUOUS" }, due)).toEqual({
			kind: "FAIL",
			reason: "INVALID_EXECUTION_CANDLE",
		});
	});

	it.each([
		{ productId: "ETH-USD" },
		{ start: due },
		{ start: order.decisionClose - 1 },
		{ intervalMs: 60_000 },
		{ open: 98 },
		{ close: 103 },
		{ high: 98 },
		{ low: 0 },
		{ open: Number.NaN },
		{ high: Number.POSITIVE_INFINITY },
	])(
		"rejects misaligned or malformed OHLC data %j even on a late wake",
		(change) => {
			expect(resolvePassiveOrder(order, unique(change), due + 300_000)).toEqual(
				{
					kind: "FAIL",
					reason: "INVALID_EXECUTION_CANDLE",
				},
			);
		},
	);

	it.each([
		{ decisionClose: -1 },
		{ decisionClose: 1.5 },
		{ intervalMs: 0 },
		{ intervalMs: -1 },
		{ intervalMs: 1.5 },
		{ decisionClose: Number.MAX_SAFE_INTEGER - order.intervalMs + 1 },
	])("rejects invalid time windows %j before waiting", (change) => {
		expect(resolvePassiveOrder({ ...order, ...change }, unique(), due)).toEqual(
			{
				kind: "FAIL",
				reason: "INVALID_TIME",
			},
		);
	});

	it.each([-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
		"rejects an invalid observation time %s",
		(at) => {
			expect(resolvePassiveOrder(order, unique(), at)).toEqual({
				kind: "FAIL",
				reason: "INVALID_TIME",
			});
		},
	);

	it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects a limit of %s",
		(limitPrice) => {
			expect(
				resolvePassiveOrder({ ...order, limitPrice }, unique(), due),
			).toEqual({
				kind: "FAIL",
				reason: "INVALID_LIMIT_PRICE",
			});
		},
	);

	it.each([
		{ productId: " " },
		{ clientOrderId: "" },
		{ quantity: 0 },
		{ quantity: Number.POSITIVE_INFINITY },
		{ priorStop: { side: "SHORT" as const, stopLossPrice: Number.NaN } },
		{ priorStop: { side: "SHORT" as const, stopLossPrice: 0 } },
	])("rejects an invalid intent %j", (change) => {
		expect(resolvePassiveOrder({ ...order, ...change }, unique(), due)).toEqual(
			{
				kind: "FAIL",
				reason: "INVALID_ORDER",
			},
		);
	});
});
