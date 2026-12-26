import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { initialStopMarketRelay, resolveStopMarketRelay } from "@dodash/models";
import { afterEach, expect, it, vi } from "vitest";
import { clockCandidateJob } from "./paper-stop-market-clock-job.mjs";
import { waitClockDependency } from "./paper-stop-market-clock-worker.mjs";
import {
	relayConnector,
	relayDigest,
	relayQuote,
	T,
} from "./paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

vi.mock("node:child_process", async (original) => {
	const actual = await original();
	return { ...actual, fork: vi.fn(actual.fork) };
});
vi.mock("node:timers/promises", async (original) => {
	const actual = await original();
	return { ...actual, setTimeout: vi.fn(actual.setTimeout) };
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.clearAllMocks();
});
const begin = (revision) => ({
	type: "BEGIN",
	now: T + (revision === 13 ? 360000 : 660000),
});
function stub() {
	const child = Object.assign(new EventEmitter(), {
		exitCode: null,
		signalCode: null,
		send: vi.fn(),
		kill: vi.fn(() => {
			queueMicrotask(() => child.emit("close"));
			return true;
		}),
	});
	fork.mockReturnValueOnce(child);
	return child;
}
it("timestamps IPC receipt before exit, projects integer milliseconds, and does not await readiness", async () => {
	let at = 5000000n;
	vi.spyOn(process.hrtime, "bigint").mockImplementation(() => at);
	const child = stub(),
		events = [begin(14)];
	const job = clockCandidateJob(events, [], 1n);
	expect(job.launchedAt).toBe(T + 73209);
	expect(fork.mock.calls[0][2]).toMatchObject({
		execPath: process.execPath,
		execArgv: ["--no-experimental-fetch"],
		env: {},
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	expect(child.send).toHaveBeenCalledOnce();
	at = 12_011_000_001n;
	const step = { book: { revision: 14 } };
	child.emit("message", {
		step,
		worker: 6000001n,
		started: 12006000001n,
		finished: 12008000001n,
	});
	expect(await job.done).toEqual({
		ok: true,
		step,
		launchedAt: job.launchedAt,
		workerAt: T + 73211,
		startedAt: T + 85211,
		finishedAt: T + 85213,
		deliveredAt: T + 85216,
	});
	child.emit("disconnect");
	child.emit("close", 0);
	await job.cancel();
	expect(child.kill).not.toHaveBeenCalled();
});
it("rechecks the monotone deadline even after sub-millisecond early wakes", async () => {
	let ns = 0n;
	vi.spyOn(process.hrtime, "bigint").mockImplementation(() => ns);
	sleep
		.mockImplementationOnce(async () => {
			ns = 11_999_999_999n;
		})
		.mockImplementationOnce(async () => {
			ns += 1000000n;
		});
	await waitClockDependency(ns);
	expect(sleep.mock.calls).toEqual([[12000], [1]]);
});
it.each(["disconnect", "error", "timeout", "cancel", "short delay", "send"])(
	"reaps a child on %s and accepts no late result",
	async (reason) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const child = stub();
		if (reason === "send")
			child.send.mockImplementation(() => {
				throw Error("offline");
			});
		const job = clockCandidateJob([begin(14)], [], process.hrtime.bigint());
		if (reason === "cancel") void job.cancel();
		if (reason === "disconnect" || reason === "error") child.emit(reason);
		if (reason === "timeout") vi.advanceTimersByTime(50000);
		if (reason === "short delay") {
			const worker = process.hrtime.bigint();
			child.emit("message", {
				step: { book: { revision: 14 } },
				worker,
				started: worker,
				finished: worker,
			});
		}
		expect(child.kill).toHaveBeenCalledOnce();
		child.emit("message", null);
		expect(await job.done).toEqual({ ok: false });
		await Promise.all([job.cancel(), job.cancel()]);
		expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
		expect(vi.getTimerCount()).toBe(0);
	},
);
it("returns a closed failure even when no process starts", async () => {
	fork.mockImplementationOnce(() => {
		throw Error("unavailable");
	});
	const job = clockCandidateJob([begin(13)], [], process.hrtime.bigint());
	expect(await job.done).toEqual({ ok: false });
	await job.cancel();
});
it("can cancel a real C14 worker immediately without waiting for its delay", async () => {
	const job = clockCandidateJob([begin(14)], [], process.hrtime.bigint());
	await job.cancel();
	expect(await job.done).toEqual({ ok: false });
});

// A fresh synthetic prefix and logical relay events only; this is one C13
// worker invocation, not the wall-clock observation session.
it("delivers an isolated native C13 step over offline IPC", async () => {
	const dir = mkdtempSync(join(tmpdir(), "clock-job-"));
	let job;
	try {
		const { bookHash, ...prefix } = await computeMarketWindow(
			T + 60000,
			windowCandles(T + 60000, 12),
			dir,
		);
		const first = {
			type: "START",
			sessionId: "clock-job",
			hash: bookHash,
			now: T + 73205,
			...prefix,
		};
		const s = resolveStopMarketRelay(initialStopMarketRelay(), first);
		const position = s.observer.position,
			events = [first],
			connector = relayConnector("control", 13);
		for (let slotAt = s.nextAt; slotAt < T + 360000; slotAt += 5000) {
			const key = {
				productId: position.productId,
				enteredAt: position.enteredAt,
				slotAt,
				generation: s.generation,
				revision: s.revision,
				parentHash: s.hash,
			};
			events.push(
				{ type: "RESERVE", ...key, now: slotAt },
				{
					type: "BOOK",
					...key,
					now: slotAt + 50,
					raw: relayQuote("control", slotAt, position),
					sentAt: slotAt + 5,
					receivedAt: slotAt + 50,
					fill: null,
				},
			);
		}
		events.push({ ...begin(13), connectorHash: relayDigest(connector) });
		job = clockCandidateJob(events, connector, process.hrtime.bigint());
		connector[0][0].n++;
		const result = await job.done;
		expect(result).toMatchObject({
			ok: true,
			launchedAt: job.launchedAt,
			step: { book: { revision: 13, arm: "C" }, operations: [] },
		});
		const times = [
			result.launchedAt,
			result.workerAt,
			result.startedAt,
			result.finishedAt,
			result.deliveredAt,
		];
		expect(times.every(Number.isSafeInteger)).toBe(true);
		expect(times).toEqual([...times].sort((a, b) => a - b));
	} finally {
		await job?.cancel();
		rmSync(dir, { recursive: true, force: true });
	}
}, 180000);
