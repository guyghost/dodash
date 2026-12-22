import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { resolvePaperStopConcurrency } from "@dodash/models";
import { createContinuityFeed } from "./paper-stop-continuity.mjs";

const boundary = Date.UTC(2027, 1, 2, 0, 15);
const products = ["SOL-USD", "ETH-USD"];
const expected = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const limit = 120000;
function startStopWorkload(origin) {
	const worker = new Worker(
		new URL("./paper-stop-concurrency-worker.mjs", import.meta.url),
		{ workerData: { origin } },
	);
	const done = new Promise((resolve, reject) => {
		worker.once("message", resolve);
		worker.once("error", () => reject(Error("WORKER_ERROR")));
		worker.once("exit", () => reject(Error("WORKER_EXIT")));
	});
	return { done, stop: () => worker.terminate() };
}
const local = {
	now: () => performance.now(),
	sleep: (ms, signal) => sleep(ms, null, { signal }),
	start: startStopWorkload,
};
function publication(productId, revision, publishedAt) {
	const initial = revision === 12;
	return {
		type: "PUBLISH",
		productId,
		revision,
		closeAt: initial ? boundary - 300000 : boundary,
		publishedAt,
		position:
			initial || productId === "SOL-USD"
				? {
						side: "LONG",
						quantity: 1,
						enteredAt: boundary - 300000,
						stop: initial ? 99 : 101,
					}
				: null,
	};
}
function project({ productId, status, fast, slow }) {
	const one = ({ samples, misses, contact }) => {
		if (contact && (contact.stop !== 101 || contact.revision !== 13))
			throw Error("INVALID_CONTACT");
		return {
			samples,
			misses,
			contactMs: contact ? contact.requestAt - boundary : null,
		};
	};
	return {
		productId,
		flat: status === "flat",
		fast: one(fast),
		slow: one(slow),
	};
}
export async function runStopConcurrency(io = local, signal) {
	const controller = new AbortController();
	const halt = () => controller.abort();
	if (signal?.aborted) throw Error("INTERRUPTED");
	signal?.addEventListener("abort", halt, { once: true });
	const feeds = products.map(createContinuityFeed);
	const ticks = [];
	let job,
		work,
		failure = null,
		trace;
	const origin = io.now();
	let last = 0;
	function elapsed() {
		const t = io.now() - origin;
		if (!Number.isFinite(t) || t < last) throw Error("INVALID_CLOCK");
		last = t;
		return t;
	}
	async function until(target) {
		while (true) {
			if (controller.signal.aborted) throw Error(failure ?? "INTERRUPTED");
			const t = elapsed();
			if (t >= limit) throw Error("TIMEOUT");
			if (t >= target) return t;
			await io.sleep(Math.ceil(target - t), controller.signal);
		}
	}
	async function tick(feed, slotMs) {
		await until(slotMs);
		let actualMs, read;
		const productId = feed.state().productId;
		const result = await feed.sample(boundary + slotMs, () => {
			actualMs = elapsed();
			read = actualMs - slotMs <= 500;
			if (!read) return null;
			const at = boundary + Math.floor(actualMs);
			return {
				sentAt: at,
				receivedAt: at,
				raw: {
					coin: productId.slice(0, -4),
					time: at,
					levels: [
						[{ px: "100", sz: "3", n: 1 }],
						[{ px: "102", sz: "3", n: 1 }],
					],
				},
			};
		});
		if (actualMs === undefined) throw Error("INVALID_CLOCK");
		if (actualMs >= limit) throw Error("TIMEOUT");
		if (
			feed.state().status === "failed" ||
			result === "SKIPPED" ||
			result === "DISCARDED"
		)
			throw Error("RELAY_ERROR");
		ticks.push({ productId, slotMs, actualMs, read });
	}
	try {
		for (const [i, feed] of feeds.entries())
			feed.publish(publication(products[i], 12, boundary - 1));
		// The 90 s tick is due just before the effective publication. Serve it under
		// the old stop rather than silently skipping it because a timer woke late.
		for (let slot = 0; slot <= 90000; slot += 5000) {
			for (const feed of feeds) await tick(feed, slot);
			if (!slot) {
				job = io.start(origin);
				job.done.then(
					(value) => {
						work = value;
					},
					() => {
						failure = "WORKER_ERROR";
						halt();
					},
				);
			}
		}
		const publishedMs = await until(90001);
		for (const [i, feed] of feeds.entries()) {
			const state = feed.publish(
				publication(products[i], 13, boundary + Math.ceil(publishedMs)),
			);
			if (state.status === "failed") throw Error("RELAY_ERROR");
		}
		if (feeds[1].next() !== null) throw Error("RELAY_ERROR");
		const active = feeds[0];
		while (active.next() !== null && active.next() - boundary < limit)
			await tick(active, active.next() - boundary);
		const engineOk =
			work?.protectedSol === true &&
			Array.isArray(work.productIds) &&
			work.productIds.length === 4 &&
			expected.every((id, i) => id === work.productIds[i]);
		trace = {
			phases: work?.phases ?? [],
			engineOk,
			publishedMs,
			ticks,
			tracks: feeds.map((f) => project(f.state())),
		};
	} catch (e) {
		if (controller.signal.aborted) throw Error(failure ?? "INTERRUPTED");
		throw e;
	} finally {
		controller.abort();
		signal?.removeEventListener("abort", halt);
		for (const f of feeds) f.stop();
		await job?.stop();
	}
	trace.cleaned = feeds.every((f) => f.state().status === "halted");
	trace.endedMs = elapsed();
	return {
		scope: "LOCAL_SYNTHETIC_CONCURRENCY",
		node: process.version,
		trace,
		verdict: resolvePaperStopConcurrency(trace),
	};
}
if (import.meta.main) {
	const controller = new AbortController();
	const interrupt = () => controller.abort();
	process.once("SIGINT", interrupt);
	process.once("SIGTERM", interrupt);
	try {
		if (process.argv.length !== 2) throw Error("INVALID_COMMAND");
		const report = await runStopConcurrency(local, controller.signal);
		console.log(JSON.stringify(report, null, 2));
		if (report.verdict.status !== "PASS") process.exitCode = 2;
	} catch (error) {
		const code = [
			"TIMEOUT",
			"INTERRUPTED",
			"WORKER_ERROR",
			"INVALID_COMMAND",
			"INVALID_CLOCK",
			"INVALID_CONTACT",
			"RELAY_ERROR",
		].includes(error.message)
			? error.message
			: "FAILED";
		console.log(JSON.stringify({ status: "FAILED", code }));
		process.exitCode = 1;
	} finally {
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", interrupt);
	}
}
