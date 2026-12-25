import { ABC_CONTINUOUS } from "./paper-abc-continuous.js";
import type { StopMarketReplayEvent as Event } from "./paper-stop-market-replay.types.js";
export const { products } = ABC_CONTINUOUS;
export const closeAt = Date.UTC(2026, 11, 25, 12),
	start = closeAt + 60_000,
	slot = start + 5000;
export const opening = { type: "START", now: start } as const;
export const long = {
	side: "LONG",
	stop: 99,
	quantity: 2,
	enteredAt: closeAt,
} as const;
export const flat = Object.fromEntries(products.map((id) => [id, null]));
export const publication = {
	type: "PUBLISHED",
	now: start + 4000,
	hash: "b".repeat(64),
	checkpointHash: "c".repeat(64),
	traceHash: "d".repeat(64),
	positions: flat,
} as const;
export const parity = {
	type: "REPLAY_VERIFIED",
	resumedHash: publication.hash,
	fullHash: publication.hash,
} as const;
export function candle(productId: string) {
	const key = {
		productId,
		slotAt: closeAt,
		kind: "CANDLE",
		now: start,
	} as const;
	return [
		{ type: "RESERVE", ...key },
		{ type: "RESULT", ...key, ok: true },
	] as const;
}
export const candles = products.map(candle);
export const grid = {
	type: "GRID_VERIFIED",
	now: start,
	hash: "a".repeat(64),
} as const;
export const prefix: Event[] = [
	opening,
	...candles.map((pair) => pair[0]),
	...candles.map((pair) => pair[1]),
	grid,
];
export function book(productId: string, slotAt = slot, sz = "10") {
	const key = { kind: "L2", productId, slotAt } as const;
	const level = (px: string) => [{ px, sz, n: 1 }];
	const raw = {
		coin: productId.slice(0, -4),
		time: slotAt + 1,
		levels: [level("100"), level("101")],
	};
	return [
		{ type: "RESERVE", ...key, now: slotAt },
		{
			type: "RESULT",
			...key,
			now: slotAt + 50,
			ok: true,
			raw,
			sentAt: slotAt + 1,
			receivedAt: slotAt + 30,
		},
	] as const satisfies readonly Event[];
}
