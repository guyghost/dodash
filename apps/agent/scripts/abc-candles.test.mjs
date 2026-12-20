import { afterEach, expect, it, vi } from "vitest";
import { readExperimentResponses as read } from "./abc-candles.mjs";

const unavailable = "SOURCE_UNAVAILABLE";
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it.each([0, 1, 2015])(
	"V2: sequential public POSTs at January cursor %i share one deadline",
	async (cursor) => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		const coins = ["BTC", "ETH", "SOL", "XRP"];
		const close = Date.UTC(2027, 0, 23, 0, 5 * (cursor + 1));
		const first = Promise.withResolvers();
		const request = vi.fn(async (_url, { body }) => {
			const { req } = JSON.parse(body);
			if (req.coin === "BTC") await first.promise;
			return Response.json([req.coin]);
		});
		const pending = read(cursor, new AbortController().signal, request);
		expect(request).toHaveBeenCalledTimes(1);
		first.resolve();
		expect(await pending).toEqual(coins.map((c) => [c]));
		expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
		expect(request).toHaveBeenCalledTimes(4);
		const shared = request.mock.calls[0][1].signal;
		for (const [i, [url, options]] of request.mock.calls.entries()) {
			expect(url).toBe("https://api.hyperliquid.xyz/info");
			expect(options.signal).toBe(shared);
			expect(options).toEqual({
				method: "POST",
				headers: { "content-type": "application/json" },
				credentials: "omit",
				redirect: "error",
				signal: shared,
				body: JSON.stringify({
					type: "candleSnapshot",
					req: {
						coin: coins[i],
						interval: "5m",
						startTime: close - (cursor ? 2 : 201) * 300_000,
						endTime: close - 1,
					},
				}),
			});
		}
	},
);

it("V2: no implicit fetch, no requests for an invalid cursor or prior STOP", async () => {
	const request = vi.fn();
	vi.stubGlobal("fetch", request);
	const signal = new AbortController().signal;
	await expect(read(0, signal)).rejects.toThrow(unavailable);
	await expect(read(0, undefined, request)).rejects.toThrow(unavailable);
	await expect(read(0, AbortSignal.abort(), request)).rejects.toThrow(
		unavailable,
	);
	for (const cursor of [-1, 0.5, 2016])
		await expect(read(cursor, signal, request)).rejects.toThrow("INVALID_GRID");
	expect(request).not.toHaveBeenCalled();
});

it("V2: cumulative 256 KiB per stream, cancel immediately at one byte over", async () => {
	const cancel = vi.fn();
	const chunk = new TextEncoder().encode(" ".repeat(131072));
	const request = vi.fn(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(chunk);
						controller.enqueue(chunk.subarray(2));
						controller.enqueue(new TextEncoder().encode("[]"));
						controller.close();
					},
				}),
			),
	);
	const signal = new AbortController().signal;
	expect(await read(0, signal, request)).toEqual([[], [], [], []]);
	const overflow = vi.fn(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(chunk);
						controller.enqueue(chunk);
						controller.enqueue(new Uint8Array(1));
					},
					cancel,
				}),
			),
	);
	await expect(read(0, signal, overflow)).rejects.toThrow(unavailable);
	expect(overflow).toHaveBeenCalledTimes(1);
	expect(cancel).toHaveBeenCalledTimes(1);
});

it("V2: no retries or partial batch on transport, HTTP, stream or JSON error", async () => {
	for (const fail of [
		() => {
			throw Error("offline");
		},
		() => new Response("", { status: 429 }),
		() => new Response(null),
		() => new Response("["),
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.error(Error("reset"));
					},
				}),
			),
	]) {
		const request = vi.fn(fail).mockResolvedValueOnce(Response.json([]));
		await expect(
			read(1, new AbortController().signal, request),
		).rejects.toThrow(unavailable);
		expect(request).toHaveBeenCalledTimes(2);
	}
});

it.each(["STOP", "timeout"])(
	"V2: %s interrupts a stalled second POST even if the transport ignores cancellation",
	async (reason) => {
		const stop = new AbortController(),
			timeout = new AbortController();
		const timer = vi
			.spyOn(AbortSignal, "timeout")
			.mockReturnValue(timeout.signal);
		const stalled = Promise.withResolvers(),
			started = Promise.withResolvers();
		const request = vi
			.fn(() => {
				started.resolve();
				return stalled.promise;
			})
			.mockResolvedValueOnce(Response.json([]));
		const pending = read(1, stop.signal, request);
		await started.promise;
		(reason === "STOP" ? stop : timeout).abort();
		await expect(pending).rejects.toThrow(unavailable);
		stalled.resolve(Response.json([]));
		await Promise.resolve();
		expect(timer).toHaveBeenCalledExactlyOnceWith(30_000);
		expect(request).toHaveBeenCalledTimes(2);
		expect(request.mock.calls[0][1].signal.aborted).toBe(true);
	},
);

it("V2: STOP cancels the active stream without waiting for the underlying cancel promise", async () => {
	const stop = new AbortController();
	const reading = Promise.withResolvers();
	const cancel = vi.fn(() => new Promise(() => {}));
	const request = vi.fn(
		() =>
			new Response(
				new ReadableStream(
					{
						pull() {
							reading.resolve();
						},
						cancel,
					},
					{ highWaterMark: 0 },
				),
			),
	);
	const pending = read(0, stop.signal, request);
	await reading.promise;
	stop.abort();
	await expect(pending).rejects.toThrow(unavailable);
	expect(cancel).toHaveBeenCalledTimes(1);
	expect(request).toHaveBeenCalledTimes(1);
});
