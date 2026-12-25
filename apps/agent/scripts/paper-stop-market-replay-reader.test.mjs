import { expect, it, vi } from "vitest";
import { createMarketReplayReader } from "./paper-stop-market-replay-reader.mjs";

const t = Date.UTC(2026, 11, 25, 12),
	start = t + 60000,
	published = start + 4000,
	slot = t + 65000;
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const long = { side: "LONG", quantity: 3, enteredAt: t, stop: 100 };
const level = (px, sz) => ({ px: String(px), sz: String(sz), n: 1 });
const quote = (coin = "BTC", time = slot) => ({
	coin,
	time,
	levels: [
		[level(100, 1), level(97, 2)],
		[level(101, 1), level(104, 2)],
	],
});
const read = (request, now = () => slot) =>
	createMarketReplayReader(start, request, now);

it("bounds anonymous requests to 4 × 212 closed candles and 48 protected frames without retries", async () => {
	let now = start;
	const request = vi.fn((_url, { body }) => {
		const { type, coin, req } = JSON.parse(body);
		return Response.json(
			type === "l2Book" ? quote(coin, now) : Array(212).fill({ s: req.coin }),
		);
	});
	const reader = read(request, () => now);
	for (const product of products) {
		expect(await reader.candle(product)).toHaveLength(212);
		await expect(reader.candle(product)).rejects.toThrow("UNAVAILABLE");
		expect(JSON.parse(request.mock.lastCall[1].body)).toEqual({
			type: "candleSnapshot",
			req: {
				coin: product.slice(0, -4),
				interval: "5m",
				startTime: t - 212 * 300000,
				endTime: t - 1,
			},
		});
	}
	const open = { ...long, stop: 99 };
	for (now = slot; now < slot + 60000; now += 5000) {
		for (const id of products) {
			const frame = await reader.book(id, now, published, open);
			expect(frame).toMatchObject({
				contact: false,
				insufficient: false,
				vwap: null,
				slotAt: now,
				receivedAt: now,
				sentAt: now,
			});
			expect(JSON.parse(request.mock.lastCall[1].body)).toEqual({
				type: "l2Book",
				coin: id.slice(0, -4),
			});
			expect(await reader.book(id, now, published, open)).toBeNull();
		}
	}
	expect(await reader.book(products[0], now, published, open)).toBeNull();
	expect(request).toHaveBeenCalledTimes(52);
	for (const [url, options] of request.mock.calls) {
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(options).toEqual({
			body: expect.any(String),
			method: "POST",
			credentials: "omit",
			redirect: "error",
			headers: { "content-type": "application/json" },
			signal: expect.any(AbortSignal),
		});
	}
});
it("returns only a technical quote on all four flat or pending-only pockets", async () => {
	let now = slot;
	const request = vi.fn((_, { body }) =>
		Response.json(quote(JSON.parse(body).coin, now)),
	);
	const reader = read(request, () => now);
	for (const id of products) {
		const frame = await reader.book(id, slot, published, null);
		expect(frame).toEqual({
			slotAt: slot,
			sentAt: slot,
			receivedAt: slot,
			bookAt: slot,
			bid: 100,
			ask: 101,
			spreadBps: expect.closeTo(10000 / 100.5, 10),
			raw: quote(id.slice(0, -4)),
			contact: false,
			insufficient: false,
			vwap: null,
		});
	}
	now += 5000;
	for (const id of products) {
		expect(await reader.book(id, now, published, null)).toBeNull();
		expect(await reader.book(id, now, published, long)).toBeNull();
	}
	expect(request).toHaveBeenCalledTimes(4);
});
it.each([
	[long, 98],
	[{ ...long, side: "SHORT", stop: 101 }, 103],
	[{ ...long, quantity: 4 }, null],
])(
	"observes whole-position depth exactly once at first contact %#",
	async (position, vwap) => {
		let now = slot + 500;
		const request = vi.fn(() => {
			now = slot + 2000;
			return Response.json(quote());
		});
		const reader = read(request, () => now);
		expect(
			await reader.book("BTC-USD", slot, published, position),
		).toMatchObject({
			sentAt: slot + 500,
			receivedAt: slot + 2000,
			contact: true,
			insufficient: vwap === null,
			vwap,
		});
		now = slot + 5000;
		expect(await reader.book("BTC-USD", now, published, position)).toBeNull();
		expect(request).toHaveBeenCalledTimes(1);
	},
);
it("refuses invalid dates, identities, publication windows, changed protection and late dispatch", async () => {
	let now = slot;
	const request = vi.fn(() => Response.json(quote()));
	for (const date of [
		NaN,
		t - 86400000 + 60000,
		t + 2 * 86400000 + 60000,
		t + 59999,
		t + 120001,
	])
		expect(() => createMarketReplayReader(date, request)).toThrow(
			"UNAVAILABLE",
		);
	expect(() => createMarketReplayReader(start)).toThrow("UNAVAILABLE");
	const late = createMarketReplayReader(t + 120000, request, () => t + 120001);
	await expect(late.candle("BTC-USD")).rejects.toThrow("UNAVAILABLE");
	const reader = read(request, () => now);
	await expect(reader.candle("BTC")).rejects.toThrow("UNAVAILABLE");
	for (const args of [
		["BTC", slot, published, long],
		["BTC-USD", slot, published + 1, long],
		["BTC-USD", slot - 1, published, long],
		["BTC-USD", slot, start - 1, long],
		["BTC-USD", slot, published, { ...long, quantity: 0 }],
		["BTC-USD", slot, published, { ...long, productId: "XRP-USD" }],
	])
		expect(await reader.book(...args)).toBeNull();
	now = slot + 501;
	expect(await reader.book("BTC-USD", slot, published, long)).toBeNull();
	now = slot + 5000;
	expect(
		await reader.book("BTC-USD", now, published, { ...long, stop: 102 }),
	).toBeNull();
	expect(request).not.toHaveBeenCalled();
});
it("misses stale, pre-publication, swapped, crossed, extended, unavailable or late frames without retry", async () => {
	for (const raw of [
		quote("BTC", slot - 2001),
		quote("BTC", published - 1),
		quote("BTC", slot + 1),
		quote("ETH"),
		{ ...quote(), levels: quote().levels.reverse() },
		{ ...quote(), private: "unsafe" },
		null,
	]) {
		const request = vi.fn(() => Response.json(raw));
		const reader = read(request);
		for (let i = 0; i < 2; i++)
			expect(await reader.book("BTC-USD", slot, published, long)).toBeNull();
		expect(request).toHaveBeenCalledTimes(1);
	}
	let now = slot;
	const reader = read(
		() => {
			now += 2001;
			return Response.json(quote("BTC", now));
		},
		() => now,
	);
	expect(await reader.book("BTC-USD", slot, published, long)).toBeNull();
});
it.each(["candle", "book"])(
	"latches 429 before aborting concurrent %s requests",
	async (source) => {
		const pending = Promise.withResolvers();
		const request = vi
			.fn()
			.mockImplementationOnce(() => pending.promise)
			.mockImplementationOnce(() => new Promise(() => {}));
		const reader = read(request);
		const calls = products
			.slice(0, 2)
			.map((id) =>
				source === "candle"
					? reader.candle(id)
					: reader.book(id, slot, published, null),
			);
		const flags = [];
		for (const [, { signal }] of request.mock.calls)
			signal.addEventListener("abort", () => flags.push(reader.limited()));
		pending.resolve(new Response("private", { status: 429 }));
		const results = await Promise.allSettled(calls);
		expect(results.map((r) => r.reason?.message)).toEqual([
			"RATE_LIMIT",
			"RATE_LIMIT",
		]);
		expect(flags).toEqual([true, true]);
		await expect(reader.book("XRP-USD", slot, published, null)).rejects.toThrow(
			"RATE_LIMIT",
		);
		await expect(reader.candle("XRP-USD")).rejects.toThrow("RATE_LIMIT");
		expect(request).toHaveBeenCalledTimes(2);
	},
);
it("STOP settles hanging requests even when their transport ignores abort", async () => {
	const request = vi.fn(() => new Promise(() => {}));
	const reader = read(request);
	const pending = reader.candle("BTC-USD"),
		frame = reader.book("SOL-USD", slot, published, null);
	reader.close();
	reader.close();
	await expect(pending).rejects.toThrow("UNAVAILABLE");
	expect(await frame).toBeNull();
	expect(reader.limited()).toBe(false);
	expect(request.mock.calls.every(([, o]) => o.signal.aborted)).toBe(true);
	expect(await reader.book("ETH-USD", slot, published, null)).toBeNull();
	expect(request).toHaveBeenCalledTimes(2);
});
it("bounds streaming bodies at 256 KiB and never leaks transport data or retries a failed reservation", async () => {
	for (const fail of [
		() => new Response(`${" ".repeat(262144)}[]`),
		() => new Response("private", { status: 500 }),
		() => Response.json(Array(211).fill(0)),
		() => {
			throw Error("private");
		},
	]) {
		const request = vi.fn(fail),
			reader = read(request);
		for (let i = 0; i < 2; i++) {
			await expect(reader.candle("BTC-USD")).rejects.toThrow(/^UNAVAILABLE$/);
			expect(await reader.book("ETH-USD", slot, published, null)).toBeNull();
		}
		expect(request).toHaveBeenCalledTimes(2);
	}
});
