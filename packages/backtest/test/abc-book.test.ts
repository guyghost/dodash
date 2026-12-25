import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import { describe, expect, it } from "vitest";
import {
	abcConfig,
	type PaperAbcBook,
	stepPaperAbcBook,
	stepReconciledAbcBook,
} from "../scripts/abc-book.js";

import { prepareReconciledSol } from "../src/replay.js";

const { products, intervalMs } = abcConfig;
function grid(offset: number, base = Date.UTC(2026, 11, 1, 12)) {
	const sequence = Array.from({ length: offset === 0 ? 201 : 1 }, (_, i) =>
		offset === 0 ? i - 200 : offset,
	);
	const candles = sequence.map((i) => {
		const start = base + i * intervalMs;
		const close = i > 0 ? 100.35 : 100;
		return {
			start,
			open: 100,
			high: close + 0.1,
			low: 99.9,
			close,
			volume: 100,
		};
	});
	const values = candles.map(({ start, close }, i): IndicatorSnapshot | null =>
		i < candles.length - 2
			? null
			: {
					snapshotId: `snapshot-${start}`,
					candleClosedAt: start,
					rsi: 50,
					emaFast: close,
					emaSlow: 100,
					macd: close - 100,
					atr: 0.2,
					historicalVolatility: 0,
					momentum: close - 100,
					periodicReturns: { 1: 0, 5: 0, 20: 0 },
					ohlcvVwap: 100,
					tradeVwap: null,
					orderBookVwap: null,
					bidAskSpread: null,
					relativeVolume: 2,
					volumeSpike: true,
					volumeTrend: 0,
					vwapDeviation: 0,
					trendStrength: 35,
				},
	);
	return {
		closedBatch: Object.fromEntries(products.map((id) => [id, candles])),
		indicators: Object.fromEntries(products.map((id) => [id, values])),
	};
}
const advance = (previous: PaperAbcBook | null, offset: number) =>
	stepPaperAbcBook({ previous, arm: "A", ...grid(offset) });

describe("P1.7c V2 — portable portfolio", () => {
	it("publishes four ordered decisions, restores a bounded window and rejects stale or mixed books", async () => {
		const first = await advance(null, 0);
		if (first === "INVALID") throw Error("FIRST");
		const { next } = first;
		expect(first.decisions.map((r) => r.productId)).toEqual(products);
		const json = JSON.stringify(next);
		const second = await advance(next, 1);
		expect(JSON.stringify(next)).toBe(json);
		expect(await advance(JSON.parse(json), 1)).toStrictEqual(second);
		if (second === "INVALID") throw Error("SECOND");
		expect(second.next.candles["BTC-USD"]).toHaveLength(200);
		expect(await advance(next, 2)).toBe("INVALID");
		expect(await advance({ ...next, arm: "B" }, 1)).toBe("INVALID");
		expect(await advance({ ...next, revision: 2 }, 1)).toBe("INVALID");
		expect(await advance({ ...next, configHash: "wrong" }, 1)).toBe("INVALID");
		const damaged = grid(1);
		damaged.indicators["XRP-USD"] = [null];
		expect(
			await stepPaperAbcBook({ arm: "A", previous: next, ...damaged }),
		).toBe("INVALID");
	});
	it("keeps a consolidated risk refusal as a decision, without admission or a reservation", async () => {
		const first = await advance(null, 0);
		if (first === "INVALID") throw Error("FIRST");
		const prior = first.next;
		// Inject the previous reports of the still-unprocessed pockets at the loss threshold.
		const last = "XRP-USD";
		const second = await advance(
			{
				...prior,
				pockets: {
					...prior.pockets,
					[last]: { ...prior.pockets[last]!, lastDailyPnl: -1000 },
				},
			},
			1,
		);
		if (second === "INVALID") throw Error("SECOND");
		expect(second.decisions[0]).toMatchObject({
			admission: "REJECTED",
			rejection: "CONSOLIDATED_DAILY_LOSS_LIMIT",
			reservation: 0,
			dueAt: null,
		});
		expect(second.operations.some((op) => op.product === "BTC-USD")).toBe(
			false,
		);
	});
});

describe("P2.1n V1 — single corrected book only", () => {
	it("keeps +1 valid but rejects +2 and +30 on the ordinary path, even on C at the trial close", async () => {
		const base = Date.UTC(2026, 11, 23, 12);
		const first = await stepPaperAbcBook({
			previous: null,
			arm: "C",
			...grid(0, base),
		});
		if (first === "INVALID") throw Error("FIRST");
		const book = first.next;
		const input = (ms: number) => ({
			arm: "C" as const,
			previous: {
				...book,
				revision: 13,
				pockets: Object.fromEntries(
					products.map((id) => [
						id,
						{
							...book.pockets[id]!,
							revision: 13,
							lastTradeAt: id === "SOL-USD" ? book.closeAt + ms : null,
						},
					]),
				),
			},
			...grid(1, base),
		});
		expect(await stepPaperAbcBook(input(1))).not.toBe("INVALID");
		for (const ms of [2, 30])
			expect(await stepPaperAbcBook(input(ms))).toBe("INVALID");
		const fake = input(30);
		for (const id of products)
			fake.closedBatch[id] = [
				{
					start: book.closeAt,
					open: 100,
					high: 100,
					low: 100,
					close: 100,
					volume: 100,
				},
			];
		expect(await stepReconciledAbcBook(fake)).toBe("INVALID");
		expect(
			await prepareReconciledSol(JSON.stringify(fake.previous)),
		).toBeNull();
		expect(
			await prepareReconciledSol(
				JSON.stringify(fake.previous.pockets["SOL-USD"]),
			),
		).toBeNull();
	});
	it("never bootstraps or falls back to ordinary replay for a healthy but unproved pocket", async () => {
		const start = { previous: null, arm: "C" as const, ...grid(0) };
		expect(await stepReconciledAbcBook(start)).toBe("INVALID");
		const result = await stepPaperAbcBook(start);
		if (result === "INVALID") throw Error("FIRST");
		const next = { arm: "C" as const, previous: result.next, ...grid(1) };
		expect(await stepPaperAbcBook(next)).not.toBe("INVALID");
		expect(await stepReconciledAbcBook(next)).toBe("INVALID");
	});
});
