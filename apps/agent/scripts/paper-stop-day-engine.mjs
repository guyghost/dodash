import { isDeepStrictEqual as same } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import {
	continuousBatch,
	STOP_DAY as grid,
	validateMarketGrid,
} from "@dodash/models";
import { deliveryBatches } from "../test/stop-cloud/economy.mjs";
import { loadShadowEngine } from "./paper-stop-shadow-book.mjs";

// Repeat the synthetic OHLC changes, not actual market data. Translate prices
// by a constant per block to keep each new open at the previous close.
export function dayBatches() {
	const seed = deliveryBatches();
	const series = grid.products.map((productId, j) => {
		const pattern = seed.flatMap((b, i) =>
			i ? [b.series[j].candles.at(-1)] : b.series[j].candles,
		);
		const shift = pattern.at(-1).close - pattern[0].open;
		const candles = Array.from({ length: grid.warmup + grid.count }, (_, i) => {
			const bar = pattern[i % pattern.length],
				delta = Math.floor(i / pattern.length) * shift;
			return {
				start: grid.archiveStart + i * grid.intervalMs,
				open: bar.open + delta,
				high: bar.high + delta,
				low: bar.low + delta,
				close: bar.close + delta,
				volume: bar.volume,
			};
		});
		return { productId, candles };
	});
	let prior = null;
	return Array.from({ length: grid.count }, (_, i) => {
		const end = grid.warmup + i + 1;
		const batch = continuousBatch(
			series.map(({ productId, candles }) => ({
				productId,
				candles: candles.slice(i ? end - 2 : 0, end),
			})),
		);
		if (
			validateMarketGrid(
				grid,
				batch,
				grid.firstClose + i * grid.intervalMs,
				prior,
			) !== "BATCH_READY"
		)
			throw Error("INVALID_GRID");
		prior = batch;
		return batch;
	});
}

// Each Tau job sees only the same prefix as the sequential indicator engine.
// Financial state never crosses worker threads. Consume results in strict order.
if (parentPort && workerData === "DAY_TAU") {
	const { enduranceIndicators } = await loadShadowEngine();
	parentPort.on("message", async ({ batch, cursor, candles }) => {
		const inputs = await enduranceIndicators(batch, {
			control: { cursor },
			books: { A: { candles } },
		});
		parentPort.postMessage(inputs);
	});
}
function submit(worker, input) {
	return new Promise((resolve, reject) => {
		function done(error, result) {
			worker.off("message", ok);
			worker.off("error", bad);
			worker.off("exit", bad);
			if (error) reject(Error("INDICATOR_FAILED", { cause: error }));
			else resolve(result);
		}
		const ok = (v) => done(null, v),
			bad = (e) => done(e || "EXIT");
		worker.once("message", ok);
		worker.once("error", bad);
		worker.once("exit", bad);
		worker.postMessage(input);
	});
}
export async function* daySteps(previous = null, limit = grid.count) {
	const batches = dayBatches();
	let cursor = previous === null ? 0 : previous.revision;
	if (
		!Number.isInteger(cursor) ||
		cursor < Number(previous !== null) ||
		!Number.isInteger(limit) ||
		limit > grid.count ||
		cursor >= limit
	)
		throw Error("INVALID_CURSOR");
	if (
		previous &&
		(previous.arm !== "C" ||
			previous.closeAt !== batches[cursor - 1].close ||
			batches[cursor].series.some(
				({ productId, candles }) =>
					!same(previous.candles?.[productId]?.at(-1), candles[0]),
			))
	)
		throw Error("INVALID_CONNECTOR");
	const { stepPaperAbcBook } = await loadShadowEngine();
	const pool = [];
	try {
		while (cursor < limit) {
			const jobs = [];
			let history = previous?.candles;
			for (let i = cursor; i < Math.min(cursor + 4, limit); i++) {
				const batch = batches[i];
				const index = i - cursor;
				pool[index] ??= new Worker(new URL(import.meta.url), {
					workerData: "DAY_TAU",
					execArgv: [],
				});
				jobs.push(submit(pool[index], { batch, cursor: i, candles: history }));
				history = Object.fromEntries(
					batch.series.map(({ productId, candles }) => [
						productId,
						i
							? [...history[productId].slice(1), candles.at(-1)]
							: candles.slice(1),
					]),
				);
			}
			for (const inputs of await Promise.all(jobs)) {
				const step = await applyDayInputs(
					stepPaperAbcBook,
					previous,
					batches[cursor],
					inputs,
				);
				cursor = step.book.revision;
				previous = step.book;
				yield step;
			}
		}
	} finally {
		await Promise.all(pool.map((worker) => worker.terminate()));
	}
}

export async function applyDayInputs(
	stepPaperAbcBook,
	previous,
	batch,
	inputs,
) {
	const cursor = previous?.revision ?? 0;
	for (const { productId, candles } of batch.series) {
		if (
			(previous && !same(previous.candles[productId].at(-1), candles[0])) ||
			!same(
				inputs.closedBatch[productId],
				previous ? candles.slice(1) : candles,
			)
		)
			throw Error("INVALID_CONNECTOR");
	}
	const result = await stepPaperAbcBook({
		previous,
		arm: "C",
		...inputs,
	});
	if (
		result === "INVALID" ||
		result.next.revision !== cursor + 1 ||
		result.next.closeAt !== batch.close
	)
		throw Error("INVALID_STEP");
	const { next: book, decisions, operations, omitted: omissions } = result;
	return { book, decisions, operations, omissions };
}
