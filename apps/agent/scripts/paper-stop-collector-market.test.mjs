import { expect, it, vi } from "vitest";
import { createCollectorMarket } from "./paper-stop-collector-market.mjs";

const t = Date.UTC(2026, 11, 23, 12),
	start = t + 60_000,
	slot = t + 350_000;
const coins = ["BTC", "ETH", "SOL", "XRP"];
const products = coins.map((coin) => `${coin}-USD`);
const quote = (coin, time) => ({
	coin,
	time,
	levels: [[{ px: "123.4", sz: "1", n: 1 }], [{ px: "123.5", sz: "2", n: 1 }]],
});

it("V2: exactly eight anonymous candle bodies and 48 L2 slots, no duplicates or excess requests", async () => {
	let now = start;
	const request = vi.fn(async (_url, { body }) => {
		const { type, coin, req } = JSON.parse(body);
		return Response.json(
			type === "l2Book" ? quote(coin, now) : [{ s: req.coin }],
		);
	});
	const market = createCollectorMarket(start, request, () => now);
	for (const revision of [12, 13]) {
		now = revision === 12 ? start : t + 360_000;
		const close = revision === 12 ? t : t + 300_000;
		for (const [i, product] of products.entries()) {
			expect(await market.candle(revision, product)).toEqual([{ s: coins[i] }]);
			await expect(market.candle(revision, product)).rejects.toThrow(
				"UNAVAILABLE",
			);
			expect(JSON.parse(request.mock.lastCall[1].body)).toEqual({
				type: "candleSnapshot",
				req: {
					coin: coins[i],
					interval: "5m",
					startTime: close - (revision === 12 ? 212 : 2) * 300_000,
					endTime: close - 1,
				},
			});
		}
	}
	for (now = slot; now <= t + 405_000; now += 5000) {
		for (const [i, product] of products.entries()) {
			expect(await market.book(product, now)).toEqual({
				bookAt: now,
				bid: 123.4,
				ask: 123.5,
			});
			expect(await market.book(product, now)).toBeNull();
			expect(JSON.parse(request.mock.lastCall[1].body)).toEqual({
				type: "l2Book",
				coin: coins[i],
			});
		}
	}
	expect(request).toHaveBeenCalledTimes(56);
	for (const [url, options] of request.mock.calls) {
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(options).toEqual({
			method: "POST",
			credentials: "omit",
			redirect: "error",
			headers: { "content-type": "application/json" },
			signal: expect.any(AbortSignal),
			body: expect.any(String),
		});
	}
});

it("V2: refuse invalid identity, revision and out-of-grid or late slots before dispatch", async () => {
	const request = vi.fn(() => Response.json([]));
	for (const invalid of [NaN, t, t + 59999, t + 120001])
		expect(() => createCollectorMarket(invalid, request)).toThrow(
			"UNAVAILABLE",
		);
	let now = slot;
	const market = createCollectorMarket(start, request, () => now);
	for (const revision of [11, "12", 13.1, 14])
		await expect(market.candle(revision, products[0])).rejects.toThrow(
			"UNAVAILABLE",
		);
	await expect(market.candle(12, "BTC")).rejects.toThrow("UNAVAILABLE");
	expect(await market.book("BTC", slot)).toBeNull();
	for (now of [slot - 5000, slot + 1, t + 410_000])
		expect(await market.book(products[0], now)).toBeNull();
	now = slot + 501;
	expect(await market.book(products[0], slot)).toBeNull();
	now = NaN;
	expect(await market.book(products[1], slot)).toBeNull();
	expect(request).not.toHaveBeenCalled();
});

it.each(["candle", "book"])(
	"V2: %s 429 latches before parallel abort and stops both channels",
	async (source) => {
		const pending = Promise.withResolvers();
		const request = vi.fn(async (_url, { body, signal }) => {
			if ((JSON.parse(body).type === "l2Book") === (source === "book"))
				return pending.promise;
			return new Promise((_, reject) =>
				signal.addEventListener("abort", () => reject(Error("aborted")), {
					once: true,
				}),
			);
		});
		const market = createCollectorMarket(start, request, () => t + 360_000);
		const calls = [
			market.candle(13, "SOL-USD"),
			market.book("ETH-USD", t + 360_000),
		];
		pending.resolve(new Response("private failure", { status: 429 }));
		for (const result of await Promise.allSettled(calls))
			expect(result.reason?.message).toBe("RATE_LIMIT");
		expect(
			request.mock.calls.every(([, options]) => options.signal.aborted),
		).toBe(true);
		await expect(market.candle(13, "ETH-USD")).rejects.toThrow("RATE_LIMIT");
		await expect(market.book("BTC-USD", t + 360_000)).rejects.toThrow(
			"RATE_LIMIT",
		);
		expect(request).toHaveBeenCalledTimes(2);
	},
);

it("V2: STOP cancels hanging reads; concurrent attempts and late replies cannot reopen", async () => {
	const pending = Promise.withResolvers();
	const request = vi.fn(() => pending.promise);
	const market = createCollectorMarket(start, request, () => slot);
	const candle = market.candle(12, "SOL-USD"),
		book = market.book("ETH-USD", slot);
	await expect(market.candle(12, "SOL-USD")).rejects.toThrow("UNAVAILABLE");
	expect(await market.book("ETH-USD", slot)).toBeNull();
	market.close();
	market.close();
	await expect(candle).rejects.toThrow("UNAVAILABLE");
	expect(await book).toBeNull();
	expect(request.mock.calls.every(([, opts]) => opts.signal.aborted)).toBe(
		true,
	);
	pending.resolve(Response.json([]));
	await expect(market.candle(12, "XRP-USD")).rejects.toThrow("UNAVAILABLE");
	expect(await market.book("XRP-USD", slot)).toBeNull();
	expect(request).toHaveBeenCalledTimes(2);
});

it("V2: 256 KiB streaming ceiling, invalid JSON, unavailable transport and wrong shape never retry", async () => {
	for (const fail of [
		() => new Response(`${" ".repeat(262143)}[]`),
		() => new Response("["),
		() => Response.json({}),
		() => new Response("private failure", { status: 500 }),
		() => {
			throw Error("private");
		},
	]) {
		const request = vi.fn(fail),
			market = createCollectorMarket(start, request, () => slot);
		for (let i = 0; i < 2; i++) {
			await expect(market.candle(12, "ETH-USD")).rejects.toThrow("UNAVAILABLE");
			expect(await market.book("ETH-USD", slot)).toBeNull();
		}
		expect(request).toHaveBeenCalledTimes(2);
	}
});

it("V2: stale, swapped, crossed or late L2 never leak a quote", async () => {
	let now = slot + 500;
	const request = vi
		.fn()
		.mockImplementationOnce(() => Response.json(quote("BTC", slot - 1500)))
		.mockImplementationOnce(() => Response.json(quote("ETH", slot)))
		.mockImplementationOnce(() => Response.json(quote("ETH", slot - 1501)))
		.mockImplementationOnce(() => {
			const raw = quote("XRP", slot);
			raw.levels.reverse();
			return Response.json(raw);
		})
		.mockImplementationOnce(() => {
			now = slot + 7001;
			return Response.json(quote("BTC", now));
		});
	const market = createCollectorMarket(start, request, () => now);
	expect(await market.book("BTC-USD", slot)).toEqual({
		bookAt: slot - 1500,
		bid: 123.4,
		ask: 123.5,
	});
	expect(await market.book("SOL-USD", slot)).toBeNull();
	expect(await market.book("ETH-USD", slot)).toBeNull();
	expect(await market.book("XRP-USD", slot)).toBeNull();
	now = slot + 5000;
	expect(await market.book("BTC-USD", slot + 5000)).toBeNull();
});
