import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ABC_CONTINUOUS } from "@dodash/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runCollectorCommand } from "./paper-stop-collector.mjs";
import {
	collectorReport,
	runStopCollector,
} from "./paper-stop-collector-runner.mjs";
import { openCollectorJournal } from "./paper-stop-collector-storage.mjs";

const T = Date.UTC(2026, 11, 23, 12),
	id = "ETH-USD";
let dir, file;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "collector-"));
	file = join(dir, "journal.sqlite");
	vi.useFakeTimers();
	vi.setSystemTime(T + 61000);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});
function fixture({
	flat = false,
	hit = false,
	revoke = false,
	delay = 6000,
	rate = false,
} = {}) {
	const calls = [];
	const sleep = (n) => new Promise((r) => setTimeout(r, n));
	function check(type, productId) {
		const reader = openCollectorJournal(file, true);
		try {
			const e = reader.snapshot().events.at(-1);
			calls.push([e.type, e.productId]);
			if (e.type !== type || e.productId !== productId)
				throw Error("MISSING_RESERVATION");
		} finally {
			reader.close();
		}
	}
	const market = () => ({
		async candle(_rev, productId) {
			check("RESERVE_CANDLE", productId);
			await sleep(50);
			if (rate) throw Error("RATE_LIMIT");
			return [];
		},
		async book(productId, slotAt) {
			check("RESERVE_L2", productId);
			await sleep(1200);
			return { bookAt: slotAt + 1000, bid: hit ? 90 : 110, ask: 111 };
		},
		close() {},
	});
	const engine = () => ({
		async compute(revision) {
			await sleep(revision === 12 ? 100 : delay);
			const positions = Object.fromEntries(
				ABC_CONTINUOUS.products.map((p) => [p, null]),
			);
			if (!flat && !(revoke && revision === 13))
				positions[id] = {
					side: "LONG",
					quantity: 1,
					enteredAt: T,
					stop: revision === 12 ? 95 : 100,
				};
			return { positions, fingerprint: "b".repeat(64) };
		},
		async close() {},
	});
	return { market, engine, calls };
}
async function play(options) {
	const io = fixture(options);
	const job = runStopCollector(file, io);
	await vi.runAllTimersAsync();
	const report = await job;
	expect(report).toEqual(collectorReport(file));
	expect(io.calls.length).toBe(report.totals.candles + report.totals.reads);
	return report;
}
it("V2: commits before each call and observes the previous revision while C computes", async () => {
	const r = await play({});
	expect(r.status).toBe("ended");
	expect(r.totals).toMatchObject({
		candles: 8,
		reads: 12,
		books: 11,
		discarded: 1,
		shared: 4,
	});
	expect(r.coverage).toEqual({
		FAST_5: { samples: 11, gaps: 1 },
		FAST_15: { samples: 4, gaps: 0 },
	});
	const sends = r.observations.filter((e) => e.type === "RESERVE_L2");
	expect(sends.map((e) => e.revision)).toEqual([
		...Array(4).fill(12),
		...Array(8).fill(13),
	]);
	expect(
		r.observations
			.filter((e) => e.type === "BOOK" && !e.accepted)
			.map((e) => e.slotAt),
	).toEqual([T + 365000]);
});
it("V2: revocation cancels future sends and never relabels a stale reply", async () => {
	const r = await play({ revoke: true, delay: 500 });
	expect(r.status).toBe("ended");
	expect(r.totals).toMatchObject({ reads: 3, books: 2, discarded: 1 });
});
it("V2: no L2 requests or substitute probes when both publications are flat", async () => {
	const r = await play({ flat: true });
	expect(r.totals).toMatchObject({ candles: 8, reads: 0 });
	expect(r.status).toBe("ended");
});
it("V2: 429 and explicit STOP abort the session with no retry", async () => {
	const r = await play({ rate: true });
	expect(r).toMatchObject({
		status: "halted",
		code: "RATE_LIMIT",
		totals: { candles: 4, reads: 0 },
	});
	file = join(dir, "stop.sqlite");
	const controller = new AbortController();
	const job = runStopCollector(file, {
		...fixture(),
		signal: controller.signal,
	});
	controller.abort();
	expect(await job).toMatchObject({
		status: "halted",
		code: "STOP",
		pending: 4,
	});
});
it("V1: disallows live fallback, invalid dates and duplicate public destinations", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	for (const args of [
		[],
		["simulate", file],
		["--public-once", file, "again"],
		["--public-once", "--help"],
	])
		await expect(runCollectorCommand(args)).rejects.toThrow("INVALID_COMMAND");
	vi.setSystemTime(T + 59999);
	await expect(runCollectorCommand(["--public-once", file])).rejects.toThrow(
		"OUTSIDE_WINDOW",
	);
	expect(existsSync(file)).toBe(false);
	vi.setSystemTime(T + 61000);
	await play({ flat: true });
	vi.setSystemTime(T + 61000);
	await expect(runCollectorCommand(["--public-once", file])).rejects.toThrow();
	expect(fetch).not.toHaveBeenCalled();
});

it("V2: first fast contact leaves only the shared clock, with no reads after both contacts", async () => {
	const r = await play({ hit: true });
	expect(r.status).toBe("ended");
	expect(r.totals.reads).toBe(2);
	expect(r.contacts.map((c) => [c.cadence, c.slotAt])).toEqual([
		["fast", T + 350000],
		["slow", T + 360000],
	]);
	expect(r.coverage).toEqual({
		FAST_5: { samples: 1, gaps: 0 },
		FAST_15: { samples: 1, gaps: 0 },
	});
});
