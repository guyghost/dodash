import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { parentPort, Worker, workerData } from "node:worker_threads";
import {
	ABC_PROTOCOL,
	continuousBatch,
	decodePaperStopShadow,
	decodePublicPilot,
	initialPaperStopCollector,
	normalizePaperPositionProtection,
	paperStopShadowRequests,
	resolvePaperStopCollector,
	validateMarketGrid,
} from "@dodash/models";

const { products, intervalMs, warmup, arms } = ABC_PROTOCOL;
const workerTag = "STOP_COLLECTOR_C";
export function collectorRequests(revision, start) {
	const initial = paperStopShadowRequests(start);
	if (
		!initial ||
		resolvePaperStopCollector(initialPaperStopCollector(), {
			type: "START",
			now: start,
		}).status !== "running" ||
		![12, 13].includes(revision)
	)
		throw Error("INVALID_WINDOW");
	if (revision === 12) return initial;
	return initial.map(({ type, req }) => ({
		type,
		req: {
			...req,
			startTime: req.endTime + 1 - intervalMs,
			endTime: req.endTime + intervalMs,
		},
	}));
}

// A single owner for both economic publications. A failed computation cannot
// resume from a partially advanced book or be retried on this handle.
export function createCollectorEngine() {
	const worker = new Worker(new URL(import.meta.url), {
		workerData: workerTag,
		execArgv: [],
	});
	let active,
		termination,
		expected = 12,
		original;
	function stop(code) {
		termination ??= worker.terminate();
		active?.reject(Error(code));
		active = undefined;
		return termination;
	}
	worker.on("error", () => stop("ENGINE_FAILED"));
	worker.on("exit", () => stop("ENGINE_FAILED"));
	worker.on("message", ({ error, result }) => {
		if (error || !result) {
			stop(error ?? "ENGINE_FAILED");
			return;
		}
		active?.resolve(result);
		active = undefined;
	});
	return {
		async compute(revision, start, responses) {
			if (
				termination ||
				active ||
				expected !== revision ||
				revision > 13 ||
				(revision === 13 && start !== original)
			)
				throw Error("INVALID_SEQUENCE");
			collectorRequests(revision, start);
			original = start;
			expected++;
			return new Promise((resolve, reject) => {
				active = { resolve, reject };
				try {
					worker.postMessage({ revision, start, responses });
				} catch {
					stop("INVALID_GRID");
				}
			});
		},
		async close() {
			await stop("ENGINE_CLOSED");
		},
	};
}

function incremental(window) {
	return continuousBatch(
		window.series.map(({ productId, candles }) => ({
			productId,
			candles: candles.slice(-2),
		})),
	);
}
function decode(revision, start, responses, history) {
	if (
		!Array.isArray(responses) ||
		responses.length !== products.length ||
		!products.every(
			(_, i) =>
				Array.isArray(responses[i]) &&
				responses[i].length === (revision === 12 ? warmup + 12 : 2),
		)
	)
		throw Error("INVALID_GRID");
	if (revision === 12) {
		const windows = decodePaperStopShadow(start, responses);
		if (!Array.isArray(windows) || windows.length !== 12)
			throw Error("INVALID_GRID");
		return windows.map((window, i) => (i ? incremental(window) : window));
	}
	// Reuse the public 201-row decoder without fetching a second warmup. Keep
	// the connector exactly once and reject even an edited trade count.
	const rows = responses.map((pair, i) => {
		if (!same(pair[0], history[i].at(-1))) throw Error("INVALID_CONNECTOR");
		return [...history[i].slice(0, -1), ...pair];
	});
	const window = decodePublicPilot(start + intervalMs, rows);
	if (typeof window === "string") throw Error("INVALID_GRID");
	return [incremental(window)];
}

function project({ book, decisions }, firstClose) {
	if (
		book.arm !== "C" ||
		book.configHash !== arms.C.configHash ||
		decisions.length !== products.length
	)
		throw Error("INVALID_STEP");
	const positions = {};
	for (const [i, id] of products.entries()) {
		const row = decisions[i],
			p = book.pockets[id];
		if (
			row.productId !== id ||
			row.closeAt !== book.closeAt ||
			p.productId !== id ||
			p.arm !== "C" ||
			p.configHash !== book.configHash ||
			p.revision !== book.revision ||
			p.closeAt !== book.closeAt ||
			!same(p.protection, row.protection) ||
			row.positionQuantity !== p.portfolio.positionQuantity ||
			row.averagePrice !== p.portfolio.averagePrice ||
			row.cash !== p.portfolio.cash ||
			row.equity !== book.equity[id] ||
			row.lastTradeAt !== p.lastTradeAt
		)
			throw Error("INVALID_STEP");
		const q = row.positionQuantity;
		if (q === 0) {
			if (
				row.protection !== null ||
				row.averagePrice !== 0 ||
				p.enteredAt !== null
			)
				throw Error("INVALID_STEP");
			positions[id] = null;
		} else {
			const anchor = normalizePaperPositionProtection(row.protection);
			const side = q > 0 ? "LONG" : "SHORT";
			if (
				!Number.isFinite(q) ||
				!anchor ||
				anchor.side !== side ||
				anchor.averagePrice !== row.averagePrice ||
				anchor.enteredAt !== row.lastTradeAt ||
				anchor.enteredAt !== p.enteredAt ||
				anchor.enteredAt < firstClose ||
				anchor.enteredAt > book.closeAt + 1 ||
				anchor.enteredAt % intervalMs > 1
			)
				throw Error("INVALID_STEP");
			positions[id] = {
				side,
				quantity: Math.abs(q),
				enteredAt: anchor.enteredAt,
				stop: anchor.stopLossPrice,
			};
		}
	}
	return positions;
}

if (parentPort && workerData === workerTag) {
	const { applyDayInputs } = await import("./paper-stop-day-inputs.mjs");
	const { loadShadowEngine } = await import("./paper-stop-shadow-book.mjs");
	const { stepPaperAbcBook, enduranceIndicators } = await loadShadowEngine();
	let previous = null,
		last = null,
		history;
	parentPort.on("message", async ({ revision, start, responses }) => {
		try {
			const close = collectorRequests(12, start)[0].req.endTime + 1;
			const grid = {
				products,
				firstClose: close - 11 * intervalMs,
				endAt: close + intervalMs,
			};
			const batches = decode(revision, start, responses, history);
			let positions;
			for (const batch of batches) {
				const cursor = previous?.revision ?? 0;
				if (
					validateMarketGrid(
						grid,
						batch,
						grid.firstClose + cursor * intervalMs,
						last,
					) !== "BATCH_READY"
				)
					throw Error("INVALID_GRID");
				const inputs = await enduranceIndicators(batch, {
					control: { cursor },
					books: { A: { candles: previous?.candles } },
				});
				const step = await applyDayInputs(
					stepPaperAbcBook,
					previous,
					batch,
					inputs,
				);
				positions = project(step, grid.firstClose);
				previous = step.book;
				last = batch;
			}
			if (previous.revision !== revision) throw Error("INVALID_STEP");
			if (revision === 12)
				history = responses.map((rows) => rows.slice(-warmup));
			const encoded = JSON.stringify(previous);
			if (!same(JSON.parse(encoded), previous)) throw Error("INVALID_STEP");
			const fingerprint = createHash("sha256").update(encoded).digest("hex");
			parentPort.postMessage({ result: { positions, fingerprint } });
		} catch (error) {
			parentPort.postMessage({
				error: ["INVALID_GRID", "INVALID_CONNECTOR", "INVALID_STEP"].includes(
					error?.message,
				)
					? error.message
					: "ENGINE_FAILED",
			});
		}
	});
}
