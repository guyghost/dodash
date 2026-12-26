import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clockSimulation } from "./paper-stop-market-clock-injected.mjs";
import { marketClockReport } from "./paper-stop-market-clock-report.mjs";
import { runInjectedMarketClock } from "./paper-stop-market-clock-runner.mjs";
import { marketClockEffects } from "./paper-stop-market-clock-time.mjs";
import { T } from "./paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "./paper-stop-market-window-engine.mjs";
import { windowCandles } from "./paper-stop-market-window-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "clock-"));
const prefix = mkdtempSync(join(root, "prefix-"));
beforeAll(async () => {
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), prefix);
}, 180000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
function directory() {
	const dir = mkdtempSync(join(root, "session-"));
	cpSync(prefix, dir, { recursive: true });
	return dir;
}
it("V2: delivers during an outstanding quote, then settles one late sale before the second result", async () => {
	const clock = clockSimulation();
	const trace = await runInjectedMarketClock(directory(), clock);
	const report = marketClockReport(trace);
	expect(report).toMatchObject({
		mode: "INJECTED",
		code: "PASS",
		relay: "MATCH",
		observations: 120,
		reservations: 120,
		sales: [{ revision: 13, slotMs: 670000, receivedMs: 670100 }],
	});
	expect(clock.counts()).toEqual({ reads: 120, cleaned: 2 });
	expect(report.closes[0]).toMatchObject({
		deliveredMs: 65050,
		publishedMs: 65100,
		oldParentReads: 14,
	});
	expect(report.closes[1]).toMatchObject({
		deliveredMs: 74000,
		publishedMs: 74000,
		oldParentReads: 15,
		observationsInFlight: 3,
	});
	expect(report.slots.map((r) => r[0])).toEqual(
		Array.from({ length: 120 }, (_, i) => 75000 + i * 5000),
	);
	const { relay } = trace.state;
	const id = relay.fill.productId;
	expect(
		relay.candidate.book.pockets[id].portfolio.positionQuantity,
	).toBeGreaterThan(0);
	expect(relay.book.pockets[id]).toMatchObject({
		portfolio: { positionQuantity: 0, cash: relay.fill.cash },
		fees: relay.fill.fees,
		lastTradeAt: T + 670100,
	});
	expect(JSON.stringify(report)).not.toMatch(
		/SOL|portfolio|cash|levels|price|previousIndicators/,
	);
}, 240000);
it.each([
	[364999, 13],
	[365101, 12],
])(
	"V2: delivery at T+%i assigns the 365 s slot to revision %i exactly once",
	async (firstDelivery, revision) => {
		const controller = new AbortController();
		const clock = clockSimulation({ firstDelivery });
		const wait = clock.wait;
		// Stop at the next wait, after publication and the contested observation.
		clock.wait = (due) => {
			if (
				due === T + 370000 &&
				clock.counts().reads === 59 &&
				clock.sample().now >= T + firstDelivery
			)
				return controller.abort();
			return wait(due);
		};
		const trace = await runInjectedMarketClock(
			directory(),
			clock,
			controller.signal,
		);
		const report = marketClockReport(trace);
		expect(report.code).toBe("STOP");
		expect(report.closes[0].publishedMs).toBe(firstDelivery - 300000);
		expect(
			report.slots.filter(([slot]) => slot === 365000).map((row) => row[5]),
		).toEqual([revision]);
		expect(clock.counts()).toEqual({ reads: 59, cleaned: 1 });
	},
	90000,
);
it.each([
	["late-send", "INCOMPLETE", 0, 0],
	["timeout", "INCOMPLETE", 1, 0],
	["drift", "INVALID_TIME", 0, 0],
	["disconnect", "UNCERTAIN", 59, 1],
	["expiry", "EXPIRED", 67, 1],
])(
	"V2: %s never retries or publishes",
	async (fault, code, reads, cleaned) => {
		const clock = clockSimulation({ fault });
		const trace = await runInjectedMarketClock(directory(), clock);
		expect(trace.state).toMatchObject({ code, publications: 0 });
		expect(clock.counts()).toEqual({ reads, cleaned });
		expect(trace.events.some((e) => e.event?.type === "RESULT")).toBe(false);
		if (fault === "late-send")
			expect(trace.events.at(-1).event.type).toBe("MISS");
	},
	30000,
);
it("V2: interrupts a running job and never applies a late result", async () => {
	const controller = new AbortController(),
		clock = clockSimulation();
	const wait = clock.wait;
	clock.wait = (due, job) => (job ? controller.abort() : wait(due));
	const trace = await runInjectedMarketClock(
		directory(),
		clock,
		controller.signal,
	);
	expect(trace.state.code).toBe("STOP");
	expect(clock.counts().cleaned).toBe(1);
	expect(trace.events.at(-1).event.type).toBe("STOP");
}, 30000);
it("cancels the wall timer on IPC completion or signal, without starting a session", async () => {
	const clock = marketClockEffects(),
		controller = new AbortController(),
		due = clock.sample().now + 30000;
	await clock.wait(due, { done: Promise.resolve(null) }, controller.signal);
	const wait = clock.wait(due, null, controller.signal);
	controller.abort();
	await wait;
	expect(clock.sample().now).toBeLessThan(due);
});
it("rejects unknown modes and reused output folders before arming", async () => {
	for (const args of [
		["--public-once", root],
		["--wall-once", root],
		["report", root, "extra"],
	])
		await expect(
			promisify(execFile)(
				process.execPath,
				[
					"--no-experimental-fetch",
					join(import.meta.dirname, "paper-stop-market-clock.mjs"),
					...args,
				],
				{ env: {} },
			),
		).rejects.toMatchObject({
			code: 1,
			stdout: "",
			stderr: expect.stringContaining("CLOCK_CHECK_FAILED"),
		});
}, 15000);
