import { expect, it, vi } from "vitest";
import { readPublicPilot } from "./abc-pilot-public.mjs";

const now = Date.UTC(2026, 11, 20, 1, 16);
it("P1.9b reads four public candle snapshots at one close with no credentials or redirects", async () => {
	const calls = [];
	const batch = await readPublicPilot(now, async (url, options) => {
		calls.push({ url, options });
		const { req } = JSON.parse(options.body);
		return Response.json(
			Array.from({ length: 201 }, (_, i) => {
				const t = req.startTime + i * 300000;
				return {
					s: req.coin,
					i: "5m",
					t,
					T: t + 299999,
					o: "10",
					h: "11",
					l: "10",
					c: "11",
					v: "1",
					n: 1,
				};
			}),
		);
	});
	expect(batch.close).toBe(now - 60000);
	expect(calls).toHaveLength(4);
	for (const [i, { url, options }] of calls.entries()) {
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(options).toMatchObject({
			method: "POST",
			credentials: "omit",
			redirect: "error",
		});
		expect(options.headers).toEqual({ "content-type": "application/json" });
		expect(options.signal).toBe(calls[0].options.signal);
		expect(JSON.parse(options.body)).toEqual({
			type: "candleSnapshot",
			req: {
				coin: ["BTC", "ETH", "SOL", "XRP"][i],
				interval: "5m",
				startTime: batch.close - 201 * 300000,
				endTime: batch.close - 1,
			},
		});
	}
});
it("P1.9b aborts on transport, HTTP, size or JSON failure without retry or partial result", async () => {
	for (const respond of [
		() => {
			throw Error("network");
		},
		() => new Response("", { status: 429 }),
		() => new Response("x".repeat(262145)),
		() => new Response("{"),
	]) {
		const request = vi.fn(respond);
		await expect(readPublicPilot(now, request)).rejects.toThrow(
			"SOURCE_UNAVAILABLE",
		);
		expect(request).toHaveBeenCalledTimes(1);
	}
	const request = vi.fn(() => Response.json([]));
	await expect(readPublicPilot(NaN, request)).rejects.toThrow("INVALID_GRID");
	expect(request).not.toHaveBeenCalled();
	await expect(readPublicPilot(now, request)).rejects.toThrow(
		"SOURCE_UNAVAILABLE",
	);
});
