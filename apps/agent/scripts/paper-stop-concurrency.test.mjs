import { expect, it, vi } from "vitest";
import { runStopConcurrency } from "./paper-stop-concurrency.mjs";

const report = {
	productIds: ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"],
	protectedSol: true,
	phases: [
		{ name: "BLOCK_5", startMs: 200, endMs: 5200 },
		{ name: "BLOCK_10", startMs: 5201, endMs: 15201 },
		{ name: "BLOCK_30", startMs: 15202, endMs: 45202 },
		{ name: "ENGINE", startMs: 45203, endMs: 65000 },
	],
};
function fixture() {
	let time = 0;
	const stop = vi.fn();
	const job = { done: Promise.resolve(report), stop };
	const io = {
		now: () => time,
		start: vi.fn(() => job),
		sleep: vi.fn(async (ms) => {
			time += ms;
		}),
	};
	return {
		io,
		job,
		stop,
		delay: (ms) => {
			time += ms;
		},
	};
}
it("V2: absolute slots shared across cadences, replacement and immediate revocation", async () => {
	const { io, stop } = fixture();
	const { trace, verdict } = await runStopConcurrency(io);
	expect(verdict.status).toBe("PASS");
	expect(trace.ticks).toHaveLength(40);
	expect(trace.publishedMs).toBe(90001);
	expect(trace.tracks[0]).toMatchObject({
		fast: { samples: 20, contactMs: 95000 },
		slow: { samples: 8, contactMs: 105000 },
	});
	expect(trace.tracks[1]).toMatchObject({
		flat: true,
		fast: { samples: 19 },
		slow: { samples: 7 },
	});
	expect(stop).toHaveBeenCalledOnce();
});
it("V2: 501 ms delay is a miss, never replayed, next slot does not drift", async () => {
	const { io, delay } = fixture();
	io.sleep.mockImplementationOnce(async (ms) => delay(ms + 501));
	const { trace, verdict } = await runStopConcurrency(io);
	expect(trace.ticks[2]).toMatchObject({
		slotMs: 5000,
		actualMs: 5501,
		read: false,
	});
	expect(trace.ticks[4].actualMs).toBe(10000);
	expect(trace.tracks[0].fast.misses).toBe(1);
	expect(verdict.status).toBe("DEGRADED");
});
it("V2: a hung worker is terminated and cannot certify coverage", async () => {
	const { io, job, stop } = fixture();
	job.done = new Promise(() => {});
	const r = await runStopConcurrency(io);
	expect(r.verdict.status).toBe("DEGRADED");
	expect(stop).toHaveBeenCalledOnce();
});
it("V2: failure, timeout and interruption all release the worker", async () => {
	for (const code of ["WORKER_ERROR", "TIMEOUT", "INTERRUPTED"]) {
		const { io, job, delay, stop } = fixture();
		const controller = new AbortController();
		if (code === "WORKER_ERROR") job.done = Promise.reject(Error("not public"));
		if (code === "TIMEOUT")
			io.sleep.mockImplementationOnce(async () => delay(120000));
		if (code === "INTERRUPTED")
			io.sleep.mockImplementationOnce(async () => controller.abort());
		await expect(runStopConcurrency(io, controller.signal)).rejects.toThrow(
			code,
		);
		expect(stop).toHaveBeenCalledOnce();
	}
});
it("V2: interruption before start does not spawn a worker", async () => {
	const { io } = fixture();
	await expect(runStopConcurrency(io, AbortSignal.abort())).rejects.toThrow(
		"INTERRUPTED",
	);
	expect(io.start).not.toHaveBeenCalled();
});
