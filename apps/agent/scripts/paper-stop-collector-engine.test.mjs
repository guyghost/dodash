import { expect, it } from "vitest";
import {
	collectorRequests,
	createCollectorEngine,
} from "./paper-stop-collector-engine.mjs";
import { syntheticCollectorResponses as replies } from "./paper-stop-collector-fixture.mjs";

const t = Date.UTC(2026, 11, 23, 12),
	start = t + 60_000;
const coins = ["BTC", "ETH", "SOL", "XRP"];
const flat = Object.fromEntries(coins.map((coin) => [`${coin}-USD`, null]));

it("V2: builds four 212-bar bootstrap requests, then just the exact connector and next bar", () => {
	for (const revision of [12, 13]) {
		const close = revision === 12 ? t : t + 300_000;
		const count = revision === 12 ? 212 : 2;
		const expected = coins.map((coin) => ({
			type: "candleSnapshot",
			req: {
				coin,
				interval: "5m",
				startTime: close - count * 300_000,
				endTime: close - 1,
			},
		}));
		for (const now of [start, t + 120_000])
			expect(collectorRequests(revision, now)).toEqual(expected);
	}
	const bootstrap = replies(12, start),
		next = replies(13, start);
	for (const [i, pair] of next.entries()) {
		expect(bootstrap[i]).toHaveLength(212);
		expect(pair).toHaveLength(2);
		expect(pair[0]).toEqual(bootstrap[i].at(-1));
		expect(pair[1].t).toBe(t);
	}
	for (const invalid of [
		NaN,
		start - 1,
		t + 120_001,
		start - 86_400_000,
		Date.UTC(2026, 11, 23, 23, 56),
	])
		expect(() => collectorRequests(12, invalid)).toThrow("INVALID_WINDOW");
	for (const revision of [11, "12", 14])
		expect(() => collectorRequests(revision, start)).toThrow("INVALID_WINDOW");
});

it("V2: real Tau/C publishes only a protected SOL and then its reversal without blocking timers", async () => {
	const engine = createCollectorEngine();
	let ticks = 0;
	const timer = setInterval(() => ticks++, 25);
	try {
		const raw = replies(12, start);
		const bootstrap = engine.compute(12, start, raw);
		raw[0].at(-1).c = "0";
		await expect(engine.compute(13, start, [])).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
		const first = await bootstrap;
		expect(ticks).toBeGreaterThan(0);
		expect(first).toEqual({
			positions: {
				...flat,
				"SOL-USD": {
					side: "LONG",
					quantity: 5.183766069736804,
					enteredAt: t,
					stop: 165.1895926307038,
				},
			},
			fingerprint:
				"7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021",
		});
		await expect(engine.compute(13, start + 1, [])).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
		const before = ticks;
		const second = await engine.compute(13, start, replies(13, start));
		expect(ticks).toBeGreaterThan(before);
		expect(second).toEqual({
			positions: flat,
			fingerprint:
				"24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6",
		});
		await expect(engine.compute(13, start, [])).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
	} finally {
		clearInterval(timer);
		await engine.close();
	}
}, 120_000);

it("V2: rejects a changed connector even with identical OHLCV and never retries", async () => {
	const engine = createCollectorEngine();
	try {
		await engine.compute(12, start, replies(12, start));
		const next = replies(13, start);
		next[3][0].n++;
		await expect(engine.compute(13, start, next)).rejects.toThrow(
			"INVALID_CONNECTOR",
		);
		await expect(engine.compute(13, start, replies(13, start))).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
	} finally {
		await engine.close();
	}
}, 120_000);

it("V2: refuses a malformed final bootstrap row before any publication", async () => {
	const engine = createCollectorEngine();
	try {
		const raw = replies(12, start);
		raw[3].at(-1).T++;
		await expect(engine.compute(12, start, raw)).rejects.toThrow(
			"INVALID_GRID",
		);
		await expect(engine.compute(12, start, raw)).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
	} finally {
		await engine.close();
	}
}, 15_000);

it("V2: requires bootstrap first, aborts in-flight work and closes idempotently", async () => {
	const engine = createCollectorEngine();
	try {
		await expect(engine.compute(13, start, [])).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
		const pending = expect(
			engine.compute(12, start, replies(12, start)),
		).rejects.toThrow("ENGINE_CLOSED");
		await Promise.all([pending, engine.close(), engine.close()]);
		await expect(engine.compute(12, start, [])).rejects.toThrow(
			"INVALID_SEQUENCE",
		);
	} finally {
		await engine.close();
	}
});
