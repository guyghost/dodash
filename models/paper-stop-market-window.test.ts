import { describe, expect, it } from "vitest";
import {
	publish as depthPublish,
	eth,
	xrp,
} from "./paper-stop-depth-settlement.fixture.js";
import {
	initialStopDepthSettlement,
	resolveStopDepthSettlement,
} from "./paper-stop-depth-settlement.js";
import {
	batch,
	end,
	first,
	hash,
	nextHash,
	prefix,
	publish,
	reserve,
	sale,
	sample,
	second,
	source,
	start,
	T,
} from "./paper-stop-market-window.fixture.js";
import {
	marketWindowDue as due,
	initialStopMarketWindow as init,
	resolveStopMarketWindow as step,
} from "./paper-stop-market-window.js";
import type { StopMarketWindowEvent as Event } from "./paper-stop-market-window.types.js";

const run = (...events: Event[]) => events.reduce(step, init());
const watch = (...ids: string[]) => run(...prefix, publish(source(ids)));
const at = first + 100,
	seal = { type: "SEAL", now: at } as const,
	settle = { type: "SETTLED", now: at, hash, fills: [sale(eth)] } as const;
const limit = {
	productId: eth,
	type: "LIMIT",
	quantity: 2,
	side: "SELL",
	limitPrice: 105,
};
describe("P2.1u market window", () => {
	it("limits public provenance to Dec 26 UTC, inclusive startup and no midnight", () => {
		for (const delta of [60000, 120000])
			expect(run({ type: "START", now: T + delta, public: true }).status).toBe(
				"collecting",
			);
		for (const now of [
			T + 59999,
			T + 120001,
			Date.UTC(2026, 11, 26, 23, 56),
			start - 86400000,
			start + 86400000,
		])
			expect(run({ type: "START", now, public: true }).code).toBe("EXPIRED");
		expect(run({ type: "START", now: start - 86400000 }).status).toBe(
			"collecting",
		);
		expect(run({ type: "START", now: NaN }).status).toBe("failed");
	});
	it("requires unique paired candles and monotone dispatch times before computation", () => {
		const r = {
				type: "RESERVE",
				now: start,
				productId: eth,
				revision: 12,
			} as const,
			f = { ...r, type: "RESULT", ok: true } as const;
		const s = run({ type: "START", now: start });
		for (const event of [
			f,
			{ ...r, productId: "DOGE-USD" },
			{ ...r, now: start - 1 },
			{ ...r, revision: 13 as const },
			{ type: "GRID_VERIFIED" as const, now: start, hash },
		])
			expect(step(s, event).status).toBe("failed");
		const pending = step(s, r);
		expect(step(pending, r).status).toBe("failed");
		expect(step(pending, { ...f, ok: false }).code).toBe("INVALID_SOURCE");
		expect(step(pending, { ...f, now: start + 30001 }).code).toBe("EXPIRED");
		expect(step(step(pending, f), r).status).toBe("failed");
	});
	it("binds publication budget, hashes, first-slot rounding and four-pocket consistency", () => {
		const b = source([eth]),
			p = b.pockets[eth]!;
		const s = run(...prefix);
		expect(step(s, publish(b, start + 45000)).firstSlotAt).toBe(T + 110000);
		expect(step(s, publish(b, start + 45001)).code).toBe("EXPIRED");
		expect(step(s, publish(b, start + 4000)).firstSlotAt).toBe(first);
		expect(step(s, publish(b, start + 4001)).firstSlotAt).toBe(first + 5000);
		for (const patch of [
			{ hash: "" },
			{ traceHash: "A".repeat(64) },
			{ checkpointHash: "a" },
		])
			expect(step(s, { ...publish(b), ...patch }).code).toBe("INVALID_STEP");
		for (const patch of [
			{ configHash: "wrong" },
			{ revision: 15 },
			{ pockets: {} },
			{ closeAt: T + 1 },
			{ equity: { ...b.equity, [eth]: Infinity } },
			{ pockets: { ...b.pockets, [eth]: { ...p, protection: null } } },
			{
				pockets: {
					...b.pockets,
					[xrp]: { ...b.pockets[xrp]!, protection: p.protection },
				},
			},
		])
			expect(step(s, publish({ ...b, ...patch })).code).toBe("INVALID_BOOK");
	});
	it("flat with or without a pending limit needs no L2 requests; reservations remain unchanged", () => {
		const b = source(),
			pending = { ...limit, side: "BUY" };
		const held = {
			...b,
			pockets: { ...b.pockets, [eth]: { ...b.pockets[eth]!, pending } },
			exposure: { ...b.exposure, [eth]: 210 },
		};
		for (const book of [b, held]) {
			const s = run(...prefix, publish(book));
			expect(due(s, eth, first)).toBe(false);
			expect(step(s, reserve(eth)).status).toBe("failed");
			const done = end(start).reduce(step, s);
			expect(done).toMatchObject({
				code: "MATCH",
				candles: 8,
				l2: 0,
				exits: [],
			});
			expect(done.pockets[eth]?.pending).toEqual(book.pockets[eth]?.pending);
		}
		expect(
			run(...prefix, publish({ ...held, exposure: b.exposure })).code,
		).toBe("INVALID_BOOK");
	});
	it("admits PAPER_WAKE positions and flat sales at T+1, never T+2, without extending P2.1t", () => {
		const b = source([eth]);
		for (const id of [eth, xrp]) {
			const p = b.pockets[id]!;
			for (const lastTradeAt of [T + 1, T + 2]) {
				const pocket = {
					...p,
					lastTradeAt,
					enteredAt: p.protection ? lastTradeAt : null,
					protection: p.protection && {
						...p.protection,
						enteredAt: lastTradeAt,
					},
				};
				const s = run(
					...prefix,
					publish({ ...b, pockets: { ...b.pockets, [id]: pocket } }),
				);
				expect(s.code).toBe(
					lastTradeAt === T + 1 ? "PUBLISHED" : "INVALID_BOOK",
				);
				if (lastTradeAt === T + 1)
					expect(s.pockets[id]?.lastTradeAt).toBe(lastTradeAt);
			}
		}
		const old = depthPublish.book,
			p = old.pockets[xrp]!;
		const oldTime = old.closeAt + 1;
		const candidate = {
			...p,
			lastTradeAt: oldTime,
			enteredAt: oldTime,
			protection: { ...p.protection!, enteredAt: oldTime },
		};
		expect(
			resolveStopDepthSettlement(initialStopDepthSettlement(), {
				...depthPublish,
				book: { ...old, pockets: { ...old.pockets, [xrp]: candidate } },
			}).code,
		).toBe("INVALID_SOURCE");
	});
	it("halts on a concurrent covered limit or coherent short instead of cancelling or selling", () => {
		const b = source([eth]),
			p = b.pockets[eth]!;
		const short = {
			...p,
			portfolio: { cash: 10202, positionQuantity: -2, averagePrice: 101 },
			protection: { ...p.protection!, side: "SHORT", stopLossPrice: 105 },
			lastDailyPnl: 2,
		};
		for (const book of [
			{ ...b, pockets: { ...b.pockets, [eth]: { ...p, pending: limit } } },
			{
				...b,
				pockets: { ...b.pockets, [eth]: short },
				equity: { ...b.equity, [eth]: 10002 },
			},
		])
			expect(run(...prefix, publish(book))).toMatchObject({
				status: "halted",
				code: "UNSUPPORTED_POSITION",
				l2: 0,
			});
	});
	it("refuses skipped, duplicated, orphan or time-reversed observations and premature seals", () => {
		const s = watch(eth),
			r = reserve(eth),
			a = step(s, r),
			f = sample(eth);
		for (const event of [
			seal,
			f,
			reserve(eth, first + 5000),
			{ ...r, now: first - 1 },
			{ ...r, now: first + 501 },
		])
			expect(step(s, event).status).toBe("failed");
		for (const event of [
			seal,
			r,
			{ ...f, now: first },
			{ ...f, sentAt: first - 1 },
		])
			expect(step(a, event).status).toBe("failed");
		const contact = step(a, f);
		expect(due(contact, eth, first + 5000)).toBe(false);
		expect(step(contact, f).status).toBe("failed");
	});
	it("permits a late slot MISS only after dispatch cutoff, or a reserved transport error; unusable frames become gaps", () => {
		const s = watch(eth),
			a = step(s, reserve(eth)),
			miss = {
				type: "MISS",
				now: first + 500,
				slotAt: first,
				productId: eth,
			} as const;
		expect(step(s, miss).status).toBe("failed");
		expect(step(s, { ...miss, now: first + 501 })).toMatchObject({
			missed: 1,
			l2: 0,
		});
		const f = sample(eth);
		for (const event of [
			miss,
			{ ...f, raw: {} },
			{ ...f, sentAt: first + 501, receivedAt: first + 550, now: first + 550 },
			{ ...f, receivedAt: first + 2001, now: first + 2001 },
		])
			expect(step(a, event)).toMatchObject({
				code: "MISSED",
				missed: 1,
				inFlight: [],
			});
	});
	it("retains the independent sale on a prior gap or shallow contact; neither allows the next grid", () => {
		for (const gap of [false, true]) {
			const s = watch(eth, xrp);
			const events: Event[] = [
				reserve(eth),
				reserve(xrp),
				sample(eth),
				gap
					? { type: "MISS", now: at, slotAt: first, productId: xrp }
					: sample(xrp, first, 98, 0.5),
			];
			if (gap)
				events.push(reserve(xrp, first + 5000), sample(xrp, first + 5000));
			const now = events.at(-1)!.now;
			const priced = step(events.reduce(step, s), { ...seal, now });
			expect(priced.exits.map((x) => x.productId)).toEqual([eth]);
			const done = step(priced, { ...settle, now });
			expect(done).toMatchObject({
				status: "halted",
				code: gap ? "INCOMPLETE" : "INSUFFICIENT_DEPTH",
				fills: settle.fills,
			});
			expect(done.pockets[eth]?.protection).toBeNull();
			expect(done.pockets[xrp]?.protection).not.toBeNull();
			expect(step(done, batch(13)[0]!)).toBe(done);
		}
	});
	it("checks the complete first-contact sale and blocks bad settlement proofs", () => {
		const s = [reserve(eth), sample(eth), seal].reduce(step, watch(eth));
		expect(s.exits[0]).toMatchObject({ vwap: 97, receivedAt: at });
		const f = sale(eth);
		for (const patch of [
			{ hash: "fake" },
			{ fills: [] },
			{ fills: [f, f] },
			{ fills: [{ ...f, fee: 0 }] },
			{ fills: [{ ...f, lastTradeAt: at + 1 }] },
		])
			expect(step(s, { ...settle, ...patch }).code).toBe("INVALID_SETTLEMENT");
		expect(step(s, settle).status).toBe("waiting");
	});
	it("enforces dispatch at +360s, advancement strictly before +410s, independent verification and mismatch", () => {
		const s = run(...prefix, publish(), ...end(start).slice(0, 2));
		for (const now of [second - 1, second + 501])
			expect(step(s, batch(13, now)[0]!).code).toBe("EXPIRED");
		const a = batch(13, second + 500).reduce(step, s);
		expect(step(a, { type: "ADVANCED", hash, now: T + 410000 }).code).toBe(
			"EXPIRED",
		);
		const v = step(a, { type: "ADVANCED", hash, now: T + 409999 });
		expect(
			step(v, { type: "VERIFIED", hash: nextHash, now: T + 420000 }).code,
		).toBe("MISMATCH");
	});
	it("stops without retry on rate limit, explicit stop, closed failures or uncertain reservations", () => {
		const a = step(watch(eth), reserve(eth));
		for (const type of ["RATE_LIMIT", "STOP", "RECOVER"] as const) {
			const s = step(a, { type, now: first });
			expect(s.code).toBe(type === "RECOVER" ? "UNCERTAIN" : type);
			expect(step(s, sample(eth))).toBe(s);
			expect(step(s, { type: "RESET", now: first })).toEqual(init());
		}
		const failed = step(a, { type: "FAIL", code: "INVALID_STEP", now: first });
		expect(step(failed, sample(eth))).toBe(failed);
	});
});
