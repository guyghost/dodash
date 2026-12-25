import { describe, expect, it } from "vitest";
import {
	book,
	eth,
	fill,
	frame,
	publish,
	slot,
	T,
	xrp,
} from "./paper-stop-depth-settlement.fixture.js";
import {
	initialStopDepthSettlement as init,
	resolveStopDepthSettlement as step,
} from "./paper-stop-depth-settlement.js";
import type { StopDepthSettlementEvent as Event } from "./paper-stop-depth-settlement.types.js";

const run = (...events: Event[]) => events.reduce(step, init());
const seal = { type: "SEAL" } as const,
	settled = { type: "SETTLED", fills: [] } as const;
const e = frame(eth),
	x = frame(xrp),
	quiet = frame(xrp, 99);
describe("P2.1t depth settlement", () => {
	it("requires an authenticated four-product C source with consistent balances and protections", () => {
		const b = book(),
			p = b.pockets[eth]!;
		for (const bad of [
			{ hash: "0".repeat(64) },
			{ trialId: "" },
			{ publishedAt: T - 1 },
			{ publishedAt: T + 300000 },
			{ publishedAt: T + 0.5 },
			{ book: { ...b, revision: 16 } },
			{ book: { ...b, arm: "B" } },
			{ book: { ...b, pockets: {} } },
			{ book: { ...b, exposure: { ...b.exposure, [eth]: NaN } } },
		])
			expect(run({ ...publish, ...bad }).code).toBe("INVALID_SOURCE");
		for (const patch of [
			{ fees: -1 },
			{ enteredAt: T + 1 },
			{ lastDailyPnl: 0 },
			{ protection: null },
			{ previousMark: { price: 1, candleClosedAt: T } },
			{
				pending: {
					type: "LIMIT",
					side: "SELL",
					quantity: 2,
					limitPrice: 105,
					productId: eth,
				},
			},
			{ portfolio: { ...p.portfolio, positionQuantity: -2 } },
			{ dailyRiskWindow: { openingEquity: 10000, utcDayStart: 0 } },
		])
			expect(
				run({
					...publish,
					book: { ...b, pockets: { ...b.pockets, [eth]: { ...p, ...patch } } },
				}).code,
			).toBe("INVALID_SOURCE");
	});
	it("binds slots to publication, identity, raw coin, timestamp, grid and entry", () => {
		for (const bad of [
			{ revision: 16 },
			{ enteredAt: T - 1 },
			{ trialId: "other" },
			{ hash: "" },
			{ productId: "BTC-USD" },
			{ slotAt: slot + 1 },
			{ slotAt: slot - 5000 },
			{ slotAt: T + 300000 },
			{ sentAt: slot - 1 },
			{ receivedAt: slot + 1 },
			{ raw: { ...e.raw, time: slot - 2 } },
			{ raw: x.raw },
			{ raw: { ...e.raw, time: slot + 101 } },
			{ raw: frame(eth, NaN).raw },
		])
			expect(run(publish, { ...e, ...bad }).code).toBe("INVALID_BOOK");
	});
	it("equality consumes the last level only as far as required and records receipt time", () => {
		const s = run(publish, e, x, seal);
		expect(s.exits.map((y) => y.vwap)).toEqual([97, 290 / 3]);
		expect(s.exits[0]?.receivedAt).toBe(slot + 100);
		expect(run(publish, x, e, seal)).toEqual(s);
		expect(run(publish, frame(eth, 97, 1), quiet, seal).exits[0]?.vwap).toBe(
			96,
		);
	});
	it("rejects repeated observations after first contact even when shallow", () => {
		for (const first of [e, frame(eth, 98, 0.5)])
			expect(run(publish, first, e).code).toBe("INVALID_BOOK");
	});
	it("never partially sells and preserves independently proven fills under veto", () => {
		const s = run(publish, frame(eth, 98, 0.999999999999), x, seal, {
			type: "SETTLED",
			fills: [fill(xrp, 290 / 3)],
		});
		expect(s.code).toBe("INSUFFICIENT_DEPTH");
		expect(s.pockets[eth]).toEqual(publish.book.pockets[eth]);
		expect(s.pockets[xrp]?.protection).toBeNull();
		expect(step(s, { type: "ADVANCE" })).toBe(s);
	});
	it("treats omitted, explicit and late samples as a veto even after a later contact", () => {
		const first = frame(eth, 99, 4, slot - 5000);
		for (const pre of [
			[],
			[{ ...first, type: "MISS" as const }],
			[
				{
					...first,
					sentAt: first.slotAt + 501,
					receivedAt: first.slotAt + 510,
				},
			],
			[{ ...first, receivedAt: first.slotAt + 2001 }],
		]) {
			const s = run(
				{ ...publish, publishedAt: first.slotAt },
				...pre,
				e,
				quiet,
				seal,
				settled,
			);
			expect(s.code).toBe("INCOMPLETE");
			expect(s.exits).toEqual([]);
		}
		expect(run({ ...publish, publishedAt: slot + 1 }, seal, settled).code).toBe(
			"INCOMPLETE",
		);
	});
	it("accepts inclusive timing limits without substituting a later price", () => {
		const s = run(
			publish,
			{
				...e,
				sentAt: slot + 500,
				receivedAt: slot + 2000,
				raw: { ...e.raw, time: slot },
			},
			quiet,
			seal,
			{ type: "SETTLED", fills: [{ ...fill(eth), lastTradeAt: slot + 2000 }] },
		);
		expect(s.status).toBe("ready");
	});
	it("rejects missing, duplicate or numerically altered fills", () => {
		const s = run(publish, e, quiet, seal),
			f = fill(eth);
		for (const fills of [
			[],
			[f, f],
			...[
				{ fee: 0 },
				{ fee: NaN },
				{ cash: f.cash + 1e-8 },
				{ fees: 0 },
				{ quantity: 1 },
				{ price: 98 },
				{ equity: Infinity },
				{ lastDailyPnl: 0 },
				{ realizedPnl: 0 },
				{ lastTradeAt: slot },
				{ productId: xrp },
			].map((p) => [{ ...f, ...p }]),
		])
			expect(step(s, { type: "SETTLED", fills }).code).toBe(
				"INVALID_SETTLEMENT",
			);
	});
	it("accepts native covered SELL limits only after publication and no extra exposure", () => {
		const s = run(publish, frame(eth, 99), quiet, seal, settled, {
			type: "ADVANCE",
		});
		const b = book(16),
			p = b.pockets[eth]!;
		for (const quantity of [2, 3]) {
			const pending = {
				type: "LIMIT",
				side: "SELL",
				quantity,
				productId: eth,
				limitPrice: 105,
			};
			const candidate = {
				...b,
				pockets: { ...b.pockets, [eth]: { ...p, pending } },
			};
			expect(step(s, { type: "STEP_VERIFIED", book: candidate }).status).toBe(
				quantity === 2 ? "resumed" : "failed",
			);
		}
		expect(step(s, { type: "STEP_VERIFIED", book: book(17) }).code).toBe(
			"INVALID_STEP",
		);
		expect(step(s, { type: "ADVANCE" }).code).toBe("INVALID_SEQUENCE");
	});
	it("keeps failure and explicit halt stable, RESET only at terminals", () => {
		for (const s of [
			run({ type: "HALT" }),
			run({ type: "FAIL", code: "INVALID_JOURNAL" }),
			run(publish, { type: "RESET" }),
		]) {
			expect(step(s, publish)).toBe(s);
			expect(step(s, { type: "RESET" })).toEqual(init());
		}
	});
});
