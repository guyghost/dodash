import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import {
	book,
	eth,
	fill,
	frame,
} from "./paper-stop-depth-settlement.fixture.js";
import type {
	StopDepthBook,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import type { StopMarketWindowEvent as Event } from "./paper-stop-market-window.types.js";
export const ids = ABC_PROTOCOL.products,
	T = Date.UTC(2026, 11, 26, 12),
	start = T + 60000,
	first = T + 65000,
	second = T + 360000,
	hash = "a".repeat(64),
	nextHash = "b".repeat(64);
export function source(protectedIds: readonly string[] = []): StopDepthBook {
	const b = book(),
		pockets: Record<string, StopDepthPocket> = {},
		equity: Record<string, number> = {},
		exposure: Record<string, number> = {};
	for (const id of ids) {
		const open = protectedIds.includes(id),
			p = b.pockets[open ? eth : "BTC-USD"]!;
		pockets[id] = {
			...p,
			productId: id,
			revision: 12,
			closeAt: T,
			enteredAt: open ? T : null,
			lastTradeAt: open ? T : null,
			previousMark: { price: 100, candleClosedAt: T },
			protection: p.protection && { ...p.protection, enteredAt: T },
			dailyRiskWindow: {
				openingEquity: 10000,
				utcDayStart: Date.UTC(2026, 11, 26),
			},
		};
		exposure[id] = open ? 200 : 0;
		equity[id] = open ? 9998 : 10000;
	}
	return { ...b, closeAt: T, revision: 12, pockets, equity, exposure };
}
export function batch(
	revision: 12 | 13,
	now = revision === 12 ? start : second,
): Event[] {
	return [
		...ids.map(
			(productId) => ({ type: "RESERVE", productId, revision, now }) as const,
		),
		...ids.map(
			(productId) =>
				({ type: "RESULT", productId, revision, now, ok: true }) as const,
		),
		revision === 12
			? { type: "GRID_VERIFIED", hash, now }
			: { type: "NEXT_GRID_VERIFIED", hash: nextHash, now },
	];
}
export const prefix: Event[] = [{ type: "START", now: start }, ...batch(12)];
export const publish = (book = source(), now = start) =>
	({
		type: "PUBLISHED",
		book,
		hash,
		checkpointHash: hash,
		traceHash: hash,
		now,
	}) as const;
export const reserve = (productId: string, slotAt = first) =>
	({ type: "RESERVE_L2", productId, slotAt, now: slotAt }) as const;
export function sample(productId: string, slotAt = first, bid = 98, size = 4) {
	const { raw, sentAt, receivedAt } = frame(productId, bid, size, slotAt);
	return {
		type: "BOOK",
		productId,
		slotAt,
		raw,
		sentAt,
		receivedAt,
		now: receivedAt,
	} as const;
}
export function sale(productId: string, slotAt = first) {
	return { ...fill(eth), productId, lastTradeAt: slotAt + 100 };
}
export function end(now: number): Event[] {
	return [
		{ type: "SEAL", now },
		{ type: "SETTLED", now, hash, fills: [] },
		...batch(13),
		{ type: "ADVANCED", hash: nextHash, now: second },
		{ type: "VERIFIED", hash: nextHash, now: T + 415000 },
	];
}
