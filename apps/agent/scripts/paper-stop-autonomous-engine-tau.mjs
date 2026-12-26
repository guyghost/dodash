import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { computeIndicators as native } from "@dodash/indicators-prolog";

// Four independent 200-candle folds. No portfolio, trading inputs or shared
// accumulators enter these threads. The enclosing IPC deadline bounds all four.
const pool = [];
if (!isMainThread) {
	if (typeof globalThis.fetch !== "undefined") throw Error("INVALID_CONFIG");
	parentPort.on("message", async ({ candles, config }) => {
		parentPort.postMessage(await native(candles, config));
	});
}
function start() {
	const thread = new Worker(new URL(import.meta.url), {
		env: {},
		execArgv: ["--no-experimental-fetch"],
	});
	const slot = { thread, task: null };
	thread.on("message", (result) => {
		if (!slot.task) process.exit(1);
		slot.task.resolve(result);
		slot.task = null;
	});
	thread.once("error", () => process.exit(1));
	thread.once("exit", () => process.exit(1));
	pool.push(slot);
	return slot;
}
export function computeIndicators(candles, config) {
	if (!isMainThread || !process.send || candles.length !== 200)
		throw Error("INVALID_STEP");
	const slot = pool.find((s) => !s.task) ?? (pool.length < 4 ? start() : null);
	if (!slot) throw Error("INVALID_STEP");
	slot.task = Promise.withResolvers();
	slot.thread.postMessage({ candles, config });
	return slot.task.promise;
}
