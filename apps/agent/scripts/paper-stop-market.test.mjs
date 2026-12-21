import { expect, it, vi } from "vitest";
import { captureStopMarket, replayStopMarket } from "./paper-stop-market.mjs";

function rig({ initial = 300000, lag = 0, reply } = {}) {
	let now = initial,
		index = 0;
	const request = vi.fn(async (_url, opts) => {
		const { coin } = JSON.parse(opts.body);
		const slot = Math.floor(index++ / 4);
		const px = slot === 1 ? 99 : 100;
		const raw = {
			coin,
			time: now - 20,
			levels: [
				[{ px: String(px), sz: "10", n: 2 }],
				[{ px: String(px + 0.01), sz: "20", n: 1 }],
			],
		};
		return reply?.(slot, coin, raw) ?? Response.json(raw);
	});
	return {
		now: () => now,
		sleep: async (ms) => {
			now += ms + lag;
		},
		request,
	};
}
it("V2: one bounded public tape, 15 s is a strict subset; only 5 s sees the early dip", async () => {
	const io = rig({ lag: 10 });
	const capture = await captureStopMarket(io);
	expect(io.request).toHaveBeenCalledTimes(48);
	for (const [i, [url, opts]] of io.request.mock.calls.entries()) {
		expect(url).toBe("https://api.hyperliquid.xyz/info");
		expect(opts).toMatchObject({
			method: "POST",
			redirect: "error",
			credentials: "omit",
		});
		expect(opts.headers).toEqual({ "content-type": "application/json" });
		expect(opts.signal).toBeInstanceOf(AbortSignal);
		expect(JSON.parse(opts.body)).toEqual({
			type: "l2Book",
			coin: ["BTC", "ETH", "SOL", "XRP"][i % 4],
		});
	}
	const result = replayStopMarket(capture);
	expect(result).toEqual(replayStopMarket(structuredClone(capture)));
	expect(result.valid).toBe(48);
	const {
		cadences: [fast, slow],
		quantity,
	} = result.assets.BTC;
	expect(quantity).toBeCloseTo(659.26 / 100.005);
	expect(fast.valid).toBe(12);
	expect(slow.valid).toBe(4);
	expect(fast.probes[0].contact.requestAt).toBe(capture.start + 5000);
	expect(fast.probes[0].samples).toBe(1);
	expect(slow.probes[0].contact).toBeNull();
	expect(slow.probes[0].samples).toBe(3);
	expect(fast.probes[1].samples).toBe(11);
	expect(io.request).toHaveBeenCalledTimes(48);
});
it("V2: stops following batches on 429 and never retains the error body", async () => {
	const io = rig({
		reply: (i, c) =>
			i === 1 && c === "BTC"
				? new Response("not_public", { status: 429 })
				: null,
	});
	const x = await captureStopMarket(io);
	expect(io.request).toHaveBeenCalledTimes(8);
	expect(JSON.stringify(x)).not.toContain("not_public");
	expect(x.frames[1][0].code).toBe("RATE_LIMIT");
	expect(replayStopMarket(x).valid).toBe(7);
});
it("V2: slots stay in one window, late timers never backfill", async () => {
	const io = rig({ initial: 250000, lag: 501 });
	const x = await captureStopMarket(io);
	expect(x.start).toBe(300000);
	expect(io.request).not.toHaveBeenCalled();
	expect(replayStopMarket(x).valid).toBe(0);
});
it("V2: no anchor substitution or invented liquidity after failure", async () => {
	const io = rig({
		reply: (i, c) => {
			if (!i && c === "SOL") throw Error("unavailable");
			if (i === 3 && c === "BTC") return new Response("a".repeat(262145));
			return null;
		},
	});
	const x = await captureStopMarket(io);
	const r = replayStopMarket(x);
	expect(r.complete).toBe(false);
	expect(r.valid).toBe(46);
	expect(r.assets.SOL.quantity).toBeNull();
	expect(r.assets.SOL.cadences[0].probes).toBeNull();
	expect(r.assets.BTC.cadences[1].probes[0].misses).toBe(1);
	expect(io.request).toHaveBeenCalledTimes(48);
});
it("V2: a duplicated or swapped frame cannot silently change the sample", async () => {
	const x = await captureStopMarket(rig());
	x.frames[1][0] = x.frames[0][0];
	expect(() => replayStopMarket(x)).toThrow();
});
