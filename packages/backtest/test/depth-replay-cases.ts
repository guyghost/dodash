import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import type { ContinuousBatch, StopDepthSettlementEvent } from "@dodash/models";
import { describe, expect, it } from "vitest";
import {
	abcConfig,
	type PaperAbcBook,
	stepDepthSettledAbcBook,
	stepPaperAbcBook,
} from "../scripts/abc-book.js";
import { strategies } from "../scripts/parity-config.js";
import { settleDepthEvents } from "../src/depth-settlement.js";
import { prepareDepthSales, type stepPaperAbcProduct } from "../src/replay.js";

// Reuse the same regenerated P2.1p parent as the flat-step suite.
const fixture = new URL(
	"../../../apps/agent/test/stop-container/depth-fixture.mjs",
	import.meta.url,
);
const eth = "ETH-USD",
	xrp = "XRP-USD";
async function market(previous: PaperAbcBook, id: string) {
	const { depthBatch } = await import(fixture.href);
	const batch: ContinuousBatch = depthBatch(previous, id);
	const closedBatch: Record<string, Candle[]> = {},
		indicators: Record<string, IndicatorSnapshot[]> = {};
	for (const { productId, candles } of batch.series) {
		const bar = candles.at(-1)!;
		closedBatch[productId] = [bar];
		const computed = await computeIndicators(
			[...previous.candles[productId]!.slice(1), bar],
			abcConfig.indicators,
		);
		if (!computed.ok) throw Error("INDICATORS");
		indicators[productId] = [computed.value];
	}
	return { arm: "C" as const, previous, closedBatch, indicators };
}
async function trial(raw15: string, id: string) {
	const { depthObservations } = await import(fixture.href);
	const prefix: StopDepthSettlementEvent[] = depthObservations(raw15, id);
	const { book, event, state } = await settleDepthEvents(raw15, prefix);
	const input = await market(JSON.parse(raw15).book, id);
	return {
		input,
		book,
		event,
		state,
		proof: { raw15, events: [...prefix, event] },
	};
}
export function depthReplayCases(source: () => string) {
	describe("P2.1t V2 — depth-bound C replay", () => {
		it.each(["control", "thin", "miss"])(
			"never grants an exception to %s",
			async (id) => {
				const { input, proof, state } = await trial(source(), id);
				expect(await stepDepthSettledAbcBook(input, proof)).toBe("INVALID");
				if (id === "control")
					expect(await stepPaperAbcBook(input)).toMatchObject({
						next: { revision: 16 },
					});
				else {
					expect(state.status).toBe("halted");
					expect(state.fills.map((f) => f.productId)).toEqual([xrp]);
				}
			},
			30000,
		);
		it.each(["eth", "both", "reverse", "deep"])(
			"preserves %s sales, risk and native operations through the ordinary next close",
			async (id) => {
				const { input, proof, book, event } = await trial(source(), id);
				expect(await stepPaperAbcBook({ ...input, previous: book })).toBe(
					"INVALID",
				);
				const job = stepDepthSettledAbcBook(input, proof);
				const next = await job;
				if (next === "INVALID") throw Error("DEPTH_STEP");
				expect(next.next.revision).toBe(16);
				expect(next.decisions[0]!.grossExposure).toBe(
					abcConfig.products.reduce((sum, key) => sum + book.exposure[key]!, 0),
				);
				for (const fill of event.fills) {
					const p = next.next.pockets[fill.productId]!;
					expect(p.lastTradeAt).toBe(fill.lastTradeAt);
					expect(p.fees).toBe(fill.fees);
					expect(p.portfolio.cash).toBe(fill.cash);
					expect(p.portfolio.positionQuantity).toBe(0);
					expect(
						next.operations.some(
							(op) => op.product === fill.productId && op.kind === "SETTLEMENT",
						),
					).toBe(false);
				}
				if (id === "eth") {
					expect(next.next.pockets[xrp]!.portfolio).toEqual(
						input.previous.pockets[xrp]!.portfolio,
					);
					expect(next.next.pockets[xrp]!.pending).toMatchObject({
						type: "LIMIT",
						side: "SELL",
					});
				}
				const second = await market(next.next, id);
				expect(await stepDepthSettledAbcBook(second, proof)).toBe("INVALID");
				expect(await stepPaperAbcBook(second)).toMatchObject({
					next: { revision: 17 },
				});
			},
			60000,
		);
		it("is invariant to product order but not to available depth", async () => {
			const run = async (id: string) => {
				const { input, proof, event } = await trial(source(), id);
				const result = await stepDepthSettledAbcBook(input, proof);
				if (result === "INVALID") throw Error("DEPTH_STEP");
				return {
					result,
					price: event.fills.find((f) => f.productId === eth)!.price,
				};
			};
			const both = await run("both");
			expect(await run("reverse")).toEqual(both);
			const deep = await run("deep");
			expect(deep.price).toBeGreaterThan(both.price);
			expect(deep.result.next.pockets[eth]!.portfolio.cash).toBeGreaterThan(
				both.result.next.pockets[eth]!.portfolio.cash,
			);
		}, 60000);
		it("rejects substituted parents, events, settlement fields, time and indicators", async () => {
			const { input, proof, book, event } = await trial(source(), "both");
			const step = stepDepthSettledAbcBook;
			expect(await step({ ...input, previous: book }, proof)).toBe("INVALID");
			expect(await step(input, { ...proof, raw15: `${proof.raw15} ` })).toBe(
				"INVALID",
			);
			expect(
				await step(input, { ...proof, events: proof.events.slice(1) }),
			).toBe("INVALID");
			expect(
				await step(input, { ...proof, events: proof.events.slice(0, -1) }),
			).toBe("INVALID");
			for (const key of [
				"price",
				"fee",
				"lastTradeAt",
				"quantity",
				"cash",
			] as const) {
				const fill = event.fills[0]!;
				const fake = {
					...event,
					fills: event.fills.with(0, { ...fill, [key]: fill[key] + 1 }),
				};
				expect(
					await step(input, { ...proof, events: proof.events.with(-1, fake) }),
				).toBe("INVALID");
			}
			const changed = structuredClone(input);
			const bar = changed.closedBatch[eth]![0]!;
			changed.closedBatch[eth] = [{ ...bar, start: bar.start + 1 }];
			expect(await step(changed, proof)).toBe("INVALID");
			changed.closedBatch[eth] = [bar];
			const prior = changed.indicators[eth]![0]!;
			changed.indicators[eth] = [{ ...prior, snapshotId: "different" }];
			expect(await step(changed, proof)).toBe("INVALID");
		}, 30000);
		it("binds history and candle before consuming one capability even on failure", async () => {
			const { input, proof } = await trial(source(), "both");
			const prepared = await prepareDepthSales(input, proof);
			if (!prepared) throw Error("AUTHORIZATION");
			const parent = prepared.input.previous;
			const valid = await prepareDepthSales(input, proof);
			if (!valid) throw Error("AUTHORIZATION");
			expect(prepared.steps.size).toBe(2);
			for (const [id, step] of prepared.steps) {
				const window = [
					...parent.candles[id]!.slice(1),
					input.closedBatch[id]![0]!,
				];
				const call = callPocket(step, parent, input.indicators[id]![0]!, id);
				const allowed = callPocket(
					valid.steps.get(id)!,
					parent,
					input.indicators[id]![0]!,
					id,
				);
				expect((await allowed(window)).ok).toBe(true);
				expect((await allowed(window)).ok).toBe(false);
				const index = id === eth ? 0 : window.length - 1;
				const bar = window[index]!;
				expect(
					(await call(window.with(index, { ...bar, volume: bar.volume + 1 })))
						.ok,
				).toBe(false);
				expect((await call(window)).ok).toBe(false);
			}
		}, 30000);
	});
}

export function callPocket(
	step: typeof stepPaperAbcProduct,
	book: PaperAbcBook,
	indicator: IndicatorSnapshot,
	id: string,
) {
	const p = book.pockets[id]!;
	return (candles: Candle[]) =>
		step(
			p,
			candles,
			{
				...abcConfig,
				runId: p.runId,
				agentId: "parity",
				productId: p.productId,
				strategies: strategies(book.closeAt),
				paperSignalPolicy: abcConfig.policy,
			},
			indicator,
			{
				warmup: abcConfig.warmup,
				marketMode: "PAPER_WAKE",
				passiveAnchor: "SETTLEMENT_CLOSE",
				dailyRiskMode: "PREVIOUS_MARK",
				priorStopMode: "STOP_FIRST",
				abc: { arm: "C", configHash: book.configHash, record() {} },
				async beforeStep() {},
				propose: () => null,
				commit() {},
			},
		);
}
