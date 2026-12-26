import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type ContinuousBatch,
	validateMarketGrid,
} from "@dodash/models";
import type { PaperAbcBook, PaperAbcStep } from "./abc-book.types.js";
import { indicators as config } from "./abc-indicators.js";
import {
	type AutonomousQuote,
	type AutonomousStep,
	autonomousPublication,
	autonomousSale,
} from "./autonomous-economy.js";
import { sameDepthValue } from "./depth-settlement.js";

import type { PaperAbcProductState, stepPaperAbcProduct } from "./replay.js";

type ProductStep = typeof stepPaperAbcProduct;

const { products, warmup, intervalMs } = ABC_PROTOCOL;

// The calendar is owned by the coordinator. Here we authenticate the entire
// incremental connector and derive both Tau snapshots at bootstrap, then one.
async function nativeInput(
	batch: ContinuousBatch,
	last: ContinuousBatch | null,
	previous: PaperAbcBook | null,
): Promise<PaperAbcStep> {
	const close = previous ? previous.closeAt + intervalMs : batch.close;
	const firstClose = close - (previous?.revision ?? 0) * intervalMs;
	if (
		!Number.isSafeInteger(close) ||
		firstClose <= warmup * intervalMs ||
		validateMarketGrid(
			{ products, firstClose, endAt: close },
			batch,
			close,
			last,
		) !== "BATCH_READY"
	)
		throw Error("INVALID_SOURCE");
	const closedBatch: Record<string, readonly Candle[]> = {};
	const indicators: Record<string, (IndicatorSnapshot | null)[]> = {};
	// Register both keys before yielding: completion order must not affect the
	// journal. Only market calculations run concurrently, never admissions.
	await Promise.all(
		batch.series.map(async ({ productId, candles }) => {
			const bars = previous ? candles.slice(1) : candles;
			const window = previous
				? [...previous.candles[productId]!, ...bars]
				: bars;
			closedBatch[productId] = bars;
			const series: (IndicatorSnapshot | null)[] = previous
				? []
				: Array(warmup - 1).fill(null);
			indicators[productId] = series;
			for (let offset = previous ? 1 : 0; offset <= 1; offset++) {
				const result = await computeIndicators(
					window.slice(offset, offset + warmup),
					config,
				);
				if (!result.ok) throw Error("INVALID_STEP");
				series.push(result.value);
			}
		}),
	);
	return { arm: "C", previous, closedBatch, indicators };
}
/** Incremental projection of the durable journal. Recovery feeds a new session
 * the same ordered inputs from zero. No external book ever becomes a parent. */
export function autonomousJournal(ordinary: ProductStep, settled: ProductStep) {
	let current: PaperAbcBook | null = null;
	let last: ContinuousBatch | null = null;
	let pending: { previous: PaperAbcBook | null; step: AutonomousStep } | null =
		null;
	let computing = false;
	let failed = false;
	let received = 0;
	const sold = new Map<string, number>();
	function check(ok: unknown): asserts ok {
		if (!ok || failed) throw Error("INVALID_STEP");
	}
	return {
		async begin(source: ContinuousBatch) {
			check(!pending && !computing);
			computing = true;
			const previous = current;

			try {
				const batch = structuredClone(source);
				const input = await nativeInput(batch, last, previous);
				const steps = new Map<string, ProductStep>();
				const pockets: Record<string, PaperAbcProductState> = {};
				const candles: Record<string, readonly Candle[]> = {};
				for (const [rank, id] of products.entries()) {
					const pocket = previous?.pockets[id] ?? null;
					const at = sold.get(id);
					if (at !== undefined)
						check(
							pocket &&
								pocket.lastTradeAt === at &&
								at >= pocket.closeAt &&
								at < batch.close &&
								pocket.portfolio.positionQuantity === 0 &&
								!pocket.pending &&
								!pocket.protection &&
								pocket.enteredAt === null,
						);
					const bars = input.closedBatch[id]!;
					const window = previous
						? [...previous.candles[id]!.slice(1), ...bars]
						: bars;
					const series = input.indicators[id]!;
					candles[id] = window.slice(-warmup);
					let used = false;
					steps.set(id, async (prior, history, cfg, snapshot, diag, seed) => {
						check(computing && !used && Object.keys(pockets).length === rank);
						used = true;
						check(
							cfg.productId === id &&
								cfg.agentId === "parity" &&
								cfg.runId === `parity:${id}` &&
								cfg.intervalMs === intervalMs &&
								sameDepthValue(cfg.indicators, config) &&
								diag.abc?.arm === "C" &&
								diag.abc.configHash === ABC_PROTOCOL.arms.C.configHash &&
								diag.warmup === warmup &&
								diag.marketMode === "PAPER_WAKE" &&
								diag.passiveAnchor === "SETTLEMENT_CLOSE" &&
								diag.dailyRiskMode === "PREVIOUS_MARK" &&
								diag.priorStopMode === "STOP_FIRST" &&
								sameDepthValue(prior, pocket) &&
								sameDepthValue(history, window) &&
								sameDepthValue(snapshot, series.at(-1)) &&
								sameDepthValue(seed, series.at(-2) ?? undefined),
						);
						const run = at === undefined ? ordinary : settled;
						const result = await run(
							structuredClone(pocket),
							structuredClone(window),
							cfg,
							structuredClone(series.at(-1)!),
							diag,
							structuredClone(series.at(-2) ?? undefined),
						);
						check(
							result.ok &&
								result.value.closeAt === batch.close &&
								result.value.revision === (previous?.revision ?? 0) + 1,
						);
						pockets[id] = structuredClone(result.value);
						return result;
					});
				}
				let completed = false;
				return {
					input: structuredClone(input),
					steps,
					complete(result: AutonomousStep) {
						check(
							computing &&
								!completed &&
								!pending &&
								Object.keys(pockets).length === products.length,
						);
						const step = structuredClone(result);
						check(
							sameDepthValue(step.book.pockets, pockets) &&
								sameDepthValue(step.book.candles, candles),
						);
						completed = true;
						pending = { previous, step };
						last = batch;
						sold.clear();
						computing = false;
						return structuredClone(step);
					},
				};
			} catch (error) {
				failed = true;
				throw error;
			}
		},
		book(source: AutonomousQuote) {
			check(current && !computing);
			const quote = structuredClone(source);
			const due = current.closeAt + intervalMs;
			check(
				quote.receivedAt >= received &&
					(pending ? quote.receivedAt >= due : quote.receivedAt < due),
			);
			const result = autonomousSale(current, quote);
			if (result.fill) {
				check(
					result.fill.productId === quote.productId &&
						result.fill.lastTradeAt === quote.receivedAt &&
						!sold.has(quote.productId),
				);
				sold.set(quote.productId, quote.receivedAt);
			}
			received = quote.receivedAt;
			current = result.book;
			return structuredClone(result);
		},
		publish(source: AutonomousStep): PaperAbcBook {
			check(
				pending &&
					!computing &&
					sameDepthValue(structuredClone(source), pending.step),
			);
			try {
				current = autonomousPublication(
					pending.previous,
					current,
					pending.step,
				);
				pending = null;
				return structuredClone(current);
			} catch (error) {
				failed = true;
				throw error;
			}
		},
	};
}
