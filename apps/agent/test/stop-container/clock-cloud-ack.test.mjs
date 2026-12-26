import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { clockSimulation } from "../../scripts/paper-stop-market-clock-injected.mjs";
import { runInjectedMarketClock } from "../../scripts/paper-stop-market-clock-runner.mjs";
import { T } from "../../scripts/paper-stop-market-relay-fixture.mjs";
import { computeMarketWindow } from "../../scripts/paper-stop-market-window-engine.mjs";
import { windowCandles } from "../../scripts/paper-stop-market-window-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "ack-")),
	prefix = mkdtempSync(join(root, "prefix-"));
beforeAll(async () => {
	await computeMarketWindow(T + 60000, windowCandles(T + 60000, 12), prefix);
}, 180000);
afterAll(() => rmSync(root, { recursive: true, force: true }));
function dir() {
	const target = mkdtempSync(join(root, "trial-"));
	cpSync(prefix, target, { recursive: true });
	return target;
}
it.each([500, 501])(
	"V2: counts the %i ms ACK in the send deadline",
	async (lag) => {
		const clock = clockSimulation(),
			controller = new AbortController(),
			seen = [];
		const result = await runInjectedMarketClock(
			dir(),
			clock,
			controller.signal,
			async (kind, { event }) => {
				seen.push(event?.type ?? kind);
				if (event?.type === "RESERVE") await clock.elapse(lag);
				if (event?.type === "BOOK") controller.abort();
			},
		);
		expect(clock.counts().reads).toBe(lag === 500 ? 1 : 0);
		expect(result.state.code).toBe(lag === 500 ? "STOP" : "INCOMPLETE");
		expect(seen).toEqual([
			"PREFIX",
			"START",
			"RESERVE",
			...(lag === 500 ? ["BOOK", "STOP"] : ["MISS"]),
		]);
	},
	30000,
);
it("V2: lost ACK blocks the effect and every subsequent send", async () => {
	const clock = clockSimulation(),
		seen = [];
	await expect(
		runInjectedMarketClock(dir(), clock, undefined, async (kind, { event }) => {
			seen.push(event?.type ?? kind);
			if (event?.type === "RESERVE") throw Error("lost");
		}),
	).rejects.toThrow("UNCERTAIN");
	expect(seen).toEqual(["PREFIX", "START", "RESERVE"]);
	expect(clock.counts().reads).toBe(0);
}, 30000);
it("V2: preserves IPC receipt during the outstanding BOOK acknowledgment", async () => {
	const clock = clockSimulation({ firstDelivery: 365110 }),
		stop = new AbortController();
	const result = await runInjectedMarketClock(
		dir(),
		clock,
		stop.signal,
		async (_kind, { event }) => {
			if (event?.type === "BOOK" && event.slotAt === T + 365000)
				await clock.elapse(50);
			if (event?.type === "PUBLISH") stop.abort();
		},
	);
	const delivery = result.events.find((e) => e.type === "DELIVER");
	expect(delivery).toMatchObject({ deliveredAt: T + 365110, now: T + 365150 });
	expect(result.state.publications).toBe(1);
	expect(clock.counts()).toEqual({ reads: 59, cleaned: 1 });
}, 90000);
