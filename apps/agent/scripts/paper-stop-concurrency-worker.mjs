import { parentPort, workerData } from "node:worker_threads";
import { resolvePaperStopShadow } from "@dodash/models";
import { runShadowBook } from "./paper-stop-shadow-book.mjs";
import { shadowBookFixture } from "./paper-stop-shadow-fixture.mjs";

// performance.now() is relative to the same process start on both Node threads.
async function work(origin) {
	const elapsed = () => performance.now() - origin;
	const phases = [];
	const word = new Int32Array(new SharedArrayBuffer(4));
	for (const seconds of [5, 10, 30]) {
		const startMs = elapsed();
		Atomics.wait(word, 0, 0, seconds * 1000);
		phases.push({ name: `BLOCK_${seconds}`, startMs, endMs: elapsed() });
	}
	const windows = shadowBookFixture();
	const startMs = elapsed();
	const rows = await runShadowBook(windows);
	phases.push({ name: "ENGINE", startMs, endMs: elapsed() });
	const close = windows.at(-1).close;
	const plan = resolvePaperStopShadow({
		now: close + 60000,
		publishedAt: close + 90000,
		rows,
	});
	const productIds = rows.map((row) => row.productId);
	const protectedSol =
		plan.status === "OBSERVE" &&
		plan.positions.length === 1 &&
		plan.positions[0].productId === "SOL-USD" &&
		plan.positions[0].side === "LONG";
	return { phases, productIds, protectedSol };
}
if (parentPort) parentPort.postMessage(await work(workerData.origin));
