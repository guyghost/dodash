import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type StopMarketWindowEvent as Event,
} from "@dodash/models";
import { beforeAll, expect, it } from "vitest";
import {
	abcConfig,
	type PaperAbcStep,
	stepMarketWindowAbcBook as step,
	stepPaperAbcBook,
} from "../scripts/abc-book.js";
import { settleMarketWindow } from "../src/depth-settlement.js";
import {
	type MarketWindowProof,
	prepareMarketWindowSales,
} from "../src/replay.js";
import { callPocket } from "./depth-replay-cases.js";
import { marketRelayCases } from "./market-relay-cases.js";

const start = Date.UTC(2026, 11, 26, 12, 1),
	sol = "SOL-USD";
const hash = (value: unknown) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
type NativePublication = MarketWindowProof["step12"] &
	Pick<Extract<Event, { type: "PUBLISHED" }>, "book">;
let original: NativePublication, prefix: Event[], input: PaperAbcStep;
beforeAll(async () => {
	const dir = mkdtempSync(join(tmpdir(), "abc-market-window-"));
	try {
		// Only the synthetic candles are supplied. Regenerate all 12 native C steps.
		const raw = execFileSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`
import {windowCandles} from './paper-stop-market-window-fixture.mjs';
import {computeMarketWindow} from './paper-stop-market-window-engine.mjs';
const start=${start};
const result=await computeMarketWindow(start,windowCandles(start,12),process.argv[1]);
const bars=windowCandles(start,13).map(([,b])=>({start:b.t,open:+b.o,high:+b.h,low:+b.l,close:+b.c,volume:+b.v}));
process.stdout.write(JSON.stringify({...result,bars}));`,
				dir,
			],
			{
				cwd: new URL("../../../apps/agent/scripts/", import.meta.url),
				encoding: "utf8",
				timeout: 150000,
			},
		);
		const { step, sourceHash, bookHash, traceHash, checkpointHash, bars } =
			JSON.parse(raw);
		original = step;
		const previous = original.book;
		prefix = [{ type: "START", now: start }];
		const indicators: Record<string, IndicatorSnapshot[]> = {},
			closedBatch: Record<string, Candle[]> = {};
		for (const [i, productId] of ABC_PROTOCOL.products.entries()) {
			const identity = { now: start, productId, revision: 12 as const };
			prefix.push(
				{ type: "RESERVE", ...identity },
				{ type: "RESULT", ...identity, ok: true },
			);
			const bar: Candle = bars[i];
			closedBatch[productId] = [bar];
			const computed = await computeIndicators(
				[...previous.candles[productId]!.slice(1), bar],
				abcConfig.indicators,
			);
			if (!computed.ok) throw Error("INDICATORS");
			indicators[productId] = [computed.value];
		}
		input = { arm: "C", previous, closedBatch, indicators };
		prefix.push(
			{ type: "GRID_VERIFIED", now: start, hash: sourceHash },
			{
				type: "PUBLISHED",
				now: start + 1000,
				hash: bookHash,
				traceHash,
				checkpointHash,
				book: previous,
			},
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 180000);

// Both benches use the same regenerated native step, never a saved archive.
marketRelayCases(() => {
	const { hash, traceHash, checkpointHash } = prefix.find(
		(e) => e.type === "PUBLISHED",
	)!;
	return {
		type: "START",
		sessionId: "direct",
		now: original.book.closeAt + 73205,
		hash,
		step: original,
		traceHash,
		checkpointHash,
		sourceHash: prefix.find((e) => e.type === "GRID_VERIFIED")!.hash,
	};
});

async function trial(mode: "hit" | "control" | "thin" | "miss" = "hit") {
	const events = [...prefix];
	const end = original.book.closeAt + 300000;
	for (let slotAt = start + 5000; slotAt < end; slotAt += 5000) {
		const slot = { productId: sol, slotAt };
		events.push({ type: "RESERVE_L2", now: slotAt, ...slot });
		if (mode === "miss" && slotAt === start + 5000) {
			events.push({ type: "MISS", now: slotAt + 600, ...slot });
			continue;
		}
		const best = mode === "control" ? 170 : 165,
			receivedAt = slotAt + 250;
		events.push({
			type: "BOOK",
			now: receivedAt,
			...slot,
			sentAt: slotAt + 10,
			receivedAt,
			raw: {
				coin: "SOL",
				time: slotAt + 100,
				levels: [
					[
						{ px: String(best), sz: "1", n: 1 },
						{ px: String(best - 1), sz: mode === "thin" ? "1" : "20", n: 1 },
					],
					[{ px: String(best + 1), sz: "30", n: 1 }],
				],
			},
		});
		if (mode !== "control") break;
	}
	events.push({ type: "SEAL", now: end });
	const { book, fills } = await settleMarketWindow(events);
	const settlement = {
		type: "SETTLED" as const,
		now: end,
		hash: hash(book),
		fills,
	};
	const proof = { step12: original, events: [...events, settlement] };
	return { book, fills, proof, events, settlement };
}

it("V2: settles a regenerated multi-level contact once and advances native C without double sale", async () => {
	const { book, fills, proof } = await trial();
	const fill = fills[0]!;
	expect(fill.price).toBeCloseTo(164 + 1 / fill.quantity, 10);
	expect(fill.lastTradeAt).toBe(start + 5250);
	expect(fill.fee).toBeCloseTo(fill.quantity * fill.price * 0.0006, 10);
	expect(await stepPaperAbcBook({ ...input, previous: book })).toBe("INVALID");
	expect(await step({ ...input, previous: book }, proof)).toBe("INVALID");
	const result = await step(input, proof);
	if (result === "INVALID") throw Error("INVALID_STEP");
	expect(result.next.revision).toBe(13);
	expect(result.next.pockets[sol]!.fees).toBe(fill.fees);
	expect(result.next.pockets[sol]!.lastTradeAt).toBe(fill.lastTradeAt);
	expect(
		result.operations.some((o) => o.product === sol && o.kind === "SETTLEMENT"),
	).toBe(false);
	expect(await step({ ...input, previous: result.next }, proof)).toBe(
		"INVALID",
	);
}, 30000);

it.each(["control", "thin", "miss"] as const)(
	"V2: %s never issues an exceptional step",
	async (mode) => {
		const { book, fills, proof } = await trial(mode);
		expect(fills).toEqual([]);
		expect(book).toEqual(original.book);
		expect(await step(input, proof)).toBe("INVALID");
		if (mode === "control")
			expect(await stepPaperAbcBook(input)).toMatchObject({
				next: { revision: 13 },
			});
	},
	30000,
);

it("V2: rejects substituted step12, events, settlement, candle and indicator", async () => {
	const { events, proof, settlement } = await trial();
	await expect(settleMarketWindow(proof.events)).rejects.toThrow();
	await expect(settleMarketWindow(events.slice(1))).rejects.toThrow();
	expect(
		await step(input, {
			...proof,
			step12: { ...original, operations: [...original.operations, {}] },
		}),
	).toBe("INVALID");
	const forged = structuredClone(proof.events);
	const publication = forged.find((e) => e.type === "PUBLISHED")!;
	Object.assign(publication, { hash: hash(original.book) });
	expect(await step(input, { ...proof, events: forged })).toBe("INVALID");
	const altered = structuredClone(proof.events);
	const quote = altered.find((e) => e.type === "BOOK")!.raw as {
		levels: { sz: string }[][];
	};
	quote.levels[0]![0]!.sz = "2";
	expect(await step(input, { ...proof, events: altered })).toBe("INVALID");
	for (const fake of [
		{ ...settlement, hash: hash(original.book) },
		{ ...settlement, fills: [{ ...settlement.fills[0]!, fee: 0 }] },
	])
		expect(await step(input, { ...proof, events: [...events, fake] })).toBe(
			"INVALID",
		);
	const corrupt = structuredClone(input);
	Object.assign(corrupt.closedBatch[sol]![0]!, { start: start + 1 });
	expect(await step(corrupt, proof)).toBe("INVALID");
	const bad = structuredClone(input);
	Object.assign(bad.indicators[sol]![0]!, { snapshotId: "substituted" });
	expect(await step(bad, proof)).toBe("INVALID");
}, 30000);

it("V2: checks unsold protection before a sale can erase a malformed field, even when rehashed", async () => {
	const { proof } = await trial();
	const step12 = structuredClone(original);
	for (const protection of [
		step12.book.pockets[sol]!.protection,
		step12.decisions.find((r) => r.productId === sol)!.protection,
	])
		Object.assign(protection!, { extremePrice: 0 });
	const events = proof.events.map((e) =>
		e.type === "PUBLISHED"
			? { ...e, hash: hash(step12), book: step12.book }
			: e,
	);
	expect(
		await step({ ...input, previous: step12.book }, { events, step12 }),
	).toBe("INVALID");
});

it("V2: consumes each window authorization even on substituted history", async () => {
	const { proof } = await trial();
	const prepared = await prepareMarketWindowSales(input, proof);
	if (!prepared) throw Error("INVALID_STEP");
	expect([...prepared.steps.keys()]).toEqual([sol]);
	const book = prepared.input.previous;
	const call = callPocket(
		prepared.steps.get(sol)!,
		book,
		input.indicators[sol]![0]!,
		sol,
	);
	const bars = [...book.candles[sol]!.slice(1), ...input.closedBatch[sol]!];
	expect((await call(bars.with(0, { ...bars[0]!, volume: 0 }))).ok).toBe(false);
	expect((await call(bars)).ok).toBe(false);
}, 30000);
