import { initialPaperStopCloud, resolvePaperStopCloud } from "@dodash/models";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { runStopPilot } from "./pilot.mjs";

// Even a mistaken fallback during module loading must not reach the network.
const network = vi.hoisted(() => {
	const denied = vi.fn(() => {
		throw Error("NETWORK_FORBIDDEN");
	});
	vi.stubGlobal("fetch", denied);
	return denied;
});
afterEach(() => expect(network).not.toHaveBeenCalled());
afterAll(() => vi.unstubAllGlobals());

const closeAt = Date.UTC(2026, 11, 22, 9, 40);
const coins = ["BTC", "ETH", "SOL", "XRP"];
const products = coins.map((coin) => `${coin}-USD`);
const session = (id) => `LOCAL-STOP-${id}`;
function candles({ coin, startTime }) {
	return Array.from({ length: 212 }, (_, i) => {
		const t = startTime + i * 300000;
		return {
			s: coin,
			i: "5m",
			t,
			T: t + 299999,
			o: "100",
			h: "101",
			l: "99",
			c: "100",
			v: "1",
			n: 1,
		};
	});
}
function rig({
	active = 1,
	start = closeAt + 60001,
	lag = 0,
	bid = 100,
	reply,
	delay = 0,
	gridError = false,
	invalidPosition = false,
	fault,
} = {}) {
	let now = start;
	const calls = [],
		events = [];
	const remote = new Map(
		products.map((id) => [
			id,
			{ seq: 0, state: initialPaperStopCloud(session(id), id) },
		]),
	);
	const transport = {
		snapshot: async (id) => structuredClone(remote.get(id)),
		append: async (id, seq, event) => {
			const prior = remote.get(id);
			expect(seq).toBe(prior.seq + 1);
			expect(event.productId).toBe(id);
			await Promise.resolve();
			const after = { seq, state: resolvePaperStopCloud(prior.state, event) };
			remote.set(id, after);
			events.push(structuredClone(event));
			const receipt = structuredClone(after);
			fault?.(event, receipt);
			return receipt;
		},
	};
	const io = {
		now: () => now,
		sleep: async (ms) => {
			now += ms + lag;
		},
		request: async (url, options) => {
			const body = JSON.parse(options.body);
			const pending = remote.get(`${body.coin}-USD`)?.state.pending;
			const stopped = [...remote.values()].every(
				(r) => r.state.status === "halted",
			);
			calls.push({ url, options, body, now, pending, stopped });
			if (body.type === "candleSnapshot") {
				const rows = candles(body.req);
				if (gridError) rows[100].t++;
				return Response.json(rows);
			}
			return (
				reply?.(body.coin, now) ??
				Response.json({
					coin: body.coin,
					time: now,
					levels: [
						[{ px: String(bid), sz: "10", n: 1 }],
						[{ px: "101", sz: "10", n: 1 }],
					],
				})
			);
		},
	};
	const step = vi.fn(async (windows) => {
		now += delay;
		return windows.at(-1).series.map(({ productId }, index) => ({
			productId,
			closeAt,
			positionQuantity: index < active ? 1 : 0,
			averagePrice: index < active ? 100 : 0,
			lastTradeAt: closeAt,
			protection:
				index < active && !invalidPosition
					? {
							enteredAt: closeAt,
							averagePrice: 100,
							side: "LONG",
							extremePrice: 101,
							stopLossPrice: 99,
							takeProfitPrice: 103,
						}
					: null,
		}));
	});
	return {
		io,
		step,
		transport,
		remote,
		calls,
		events,
		run: () => runStopPilot(io, transport, step),
		l2: () => calls.filter((c) => c.body.type === "l2Book"),
	};
}

describe("P2.1d V1 — admission and projection before any market observation", () => {
	it.each([60000, 120000])(
		"admits the inclusive +%i ms boundary",
		async (offset) => {
			const r = rig({ start: closeAt + offset, delay: 45000 });
			await expect(r.run()).resolves.toMatchObject({
				status: "CENSORED",
				publishedAt: closeAt + offset + 45000,
				l2Requests: 12,
			});
		},
	);
	it("aborts a candle 429 before projection or any subsequent request", async () => {
		const r = rig();
		r.io.request = vi.fn(
			async () => new Response("private-error", { status: 429 }),
		);
		await expect(r.run()).rejects.toThrow("RATE_LIMIT");
		expect(r.io.request).toHaveBeenCalledOnce();
		expect(r.events).toHaveLength(0);
		expect(r.step).not.toHaveBeenCalled();
	});
	it.each([
		closeAt + 59999,
		closeAt + 120001,
		closeAt - 86400000 + 60001,
		closeAt + 86400000 + 60001,
	])("refuses %i without a request", async (start) => {
		const r = rig({ start });
		await expect(r.run()).rejects.toThrow("OUTSIDE_WINDOW");
		expect(r.calls).toHaveLength(0);
		expect(r.events).toHaveLength(0);
		expect(r.step).not.toHaveBeenCalled();
	});
	it.each([
		[{ gridError: true }, "INVALID_GRID"],
		[{ invalidPosition: true }, "INVALID_POSITION"],
		[{ delay: 45001 }, "EXPIRED"],
		[{ delay: -1 }, "CLOCK_REGRESSION"],
	])(
		"does not publish an invalid or expired calculation: %j",
		async (options, code) => {
			const r = rig(options);
			await expect(r.run()).rejects.toThrow(code);
			expect(r.l2()).toHaveLength(0);
			expect(r.events.filter((e) => e.type === "PUBLISH")).toHaveLength(0);
		},
	);
});

describe("P2.1d V2 — isolated relay, injected books only", () => {
	it("publishes the computed four projections, reserves each frame before reading and shares 15 s samples", async () => {
		const r = rig({ active: 4, delay: 1500 });
		const result = await r.run();
		expect(result).toMatchObject({
			status: "CENSORED",
			candleRequests: 4,
			l2Requests: 48,
			witness: null,
		});
		expect(r.step).toHaveBeenCalledOnce();
		const [windows] = r.step.mock.calls[0];
		expect(windows).toHaveLength(12);
		expect(windows.at(-1).close).toBe(closeAt);
		expect(
			windows.every(
				(w) =>
					w.series.length === 4 &&
					w.series.every((s) => s.candles.length === 201),
			),
		).toBe(true);
		expect(r.calls).toHaveLength(52);
		expect(r.calls.slice(0, 4).map((c) => c.body)).toEqual(
			coins.map((coin) => ({
				type: "candleSnapshot",
				req: {
					coin,
					interval: "5m",
					startTime: closeAt - 212 * 300000,
					endTime: closeAt - 1,
				},
			})),
		);
		for (const { url, options } of r.calls) {
			expect(url).toBe("https://api.hyperliquid.xyz/info");
			expect(options).toMatchObject({
				method: "POST",
				credentials: "omit",
				redirect: "error",
			});
			expect(options.headers).toEqual({ "content-type": "application/json" });
		}
		const pubs = r.events.filter((e) => e.type === "PUBLISH");
		expect(pubs).toHaveLength(4);
		for (const id of products) {
			expect(pubs.find((e) => e.productId === id)).toMatchObject({
				sessionId: session(id),
				revision: 12,
				closeAt,
				publishedAt: closeAt + 61501,
				position: { side: "LONG", quantity: 1, stop: 99, enteredAt: closeAt },
			});
			expect(result.observations.find((o) => o.productId === id)).toMatchObject(
				{
					attempts: 12,
					fast: { samples: 12, misses: 0, contact: null },
					slow: { samples: 4, misses: 0, contact: null },
				},
			);
			expect(r.remote.get(id).state).toMatchObject({
				status: "halted",
				code: "STOPPED",
				attempts: 12,
				sharedAttempts: 4,
			});
		}
		const reserved = new Set();
		for (const { body, pending, now } of r.l2()) {
			expect(body).toEqual({
				type: "l2Book",
				coin: expect.stringMatching(/^(BTC|ETH|SOL|XRP)$/),
			});
			expect(pending).toMatchObject({ revision: 12 });
			expect(now - pending.slotAt).toBeGreaterThanOrEqual(0);
			expect(now - pending.slotAt).toBeLessThanOrEqual(500);
			expect(now).toBeLessThan(closeAt + 300000);
			reserved.add(pending.key);
		}
		expect(reserved.size).toBe(48);
		expect(JSON.stringify(result)).not.toMatch(
			/"(?:rows|cash|levels|pnl|positionQuantity)":/,
		);
	});
	it("stops reading after the first fast and shared contacts, never sending a flat product", async () => {
		const r = rig({ bid: 98 });
		const result = await r.run();
		expect(result).toMatchObject({
			status: "CENSORED",
			l2Requests: 2,
			witness: null,
		});
		expect(result.observations.map((o) => o.productId)).toEqual(["BTC-USD"]);
		expect(r.l2().map((c) => c.body.coin)).toEqual(["BTC", "BTC"]);
		expect(r.l2().map((c) => c.pending.slotAt)).toEqual([
			closeAt + 65000,
			closeAt + 75000,
		]);
		expect(
			result.observations.find((o) => o.productId === "BTC-USD"),
		).toMatchObject({
			attempts: 2,
			fast: { contact: { requestAt: closeAt + 65000 } },
			slow: { contact: { requestAt: closeAt + 75000 } },
		});
	});
	it("runs the independent witness only after all four flat relays have stopped", async () => {
		const r = rig({ active: 0 });
		const result = await r.run();
		expect(result).toMatchObject({
			status: "FLAT",
			candleRequests: 4,
			l2Requests: 48,
			observations: [],
			witness: { valid: 48, complete: true },
		});
		expect(
			r.events.filter((e) => e.type === "PUBLISH").map((e) => e.position),
		).toEqual([null, null, null, null]);
		expect(r.events.filter((e) => e.type === "RESERVE")).toHaveLength(0);
		expect(r.l2()).toHaveLength(48);
		expect(r.l2().every((c) => c.stopped)).toBe(true);
		for (const coin of coins)
			expect(r.l2().filter((c) => c.body.coin === coin)).toHaveLength(12);
	});
	it("skips missed slots without reservation, backfill or a fallback witness", async () => {
		const r = rig({ lag: 501 });
		const result = await r.run();
		expect(result).toMatchObject({
			status: "CENSORED",
			l2Requests: 0,
			witness: null,
		});
		expect(r.l2()).toHaveLength(0);
		expect(r.events.filter((e) => e.type === "MISS")).toHaveLength(12);
		expect(
			result.observations.find((o) => o.productId === "BTC-USD"),
		).toMatchObject({ attempts: 0, fast: { misses: 12 }, slow: { misses: 4 } });
	});
	it("charges an unavailable read and stops on L2 429 without retry or error payload", async () => {
		let n = 0;
		const r = rig({
			reply: () =>
				new Response("private-error", { status: ++n === 1 ? 503 : 429 }),
		});
		const result = await r.run();
		expect(result).toMatchObject({
			status: "RATE_LIMIT",
			l2Requests: 2,
			witness: null,
		});
		expect(
			r.events.filter((e) => e.productId === "BTC-USD").map((e) => e.type),
		).toContain("UNAVAILABLE");
		expect(r.remote.get("BTC-USD").state).toMatchObject({
			code: "RATE_LIMIT",
			attempts: 2,
		});
		expect(r.l2()).toHaveLength(2);
		expect(JSON.stringify(result)).not.toContain("private-error");
	});
	it("ends a flat witness after the in-flight 429 batch", async () => {
		const r = rig({
			active: 0,
			reply: (coin) =>
				coin === "ETH" ? new Response("", { status: 429 }) : undefined,
		});
		await expect(r.run()).resolves.toMatchObject({
			status: "RATE_LIMIT",
			l2Requests: 4,
			observations: [],
			witness: { valid: 3, complete: false },
		});
		expect(r.l2().map((c) => c.body.coin)).toEqual(coins);
	});
	it("rejects a stale initial sequence before any publication", async () => {
		const r = rig();
		r.remote.get("XRP-USD").seq++;
		await expect(r.run()).rejects.toThrow("REMOTE_DIVERGENCE");
		expect(r.events).toHaveLength(0);
		expect(r.l2()).toHaveLength(0);
	});
	it("refuses divergent state at the correct RPC sequence before reading", async () => {
		const r = rig({
			fault: (event, receipt) => {
				if (event.type === "RESERVE") receipt.state.attempts++;
			},
		});
		await expect(r.run()).rejects.toThrow("REMOTE_DIVERGENCE");
		expect(r.l2()).toHaveLength(0);
	});
	it.each(["RESERVE", "BOOK"])(
		"does not repeat an uncertain %s write",
		async (lost) => {
			const r = rig({
				fault: (event) => {
					if (event.type === lost) throw Error("ACK_LOST");
				},
			});
			await expect(r.run()).rejects.toThrow("ACK_LOST");
			expect(r.events.filter((e) => e.type === lost)).toHaveLength(1);
			expect(r.l2()).toHaveLength(lost === "RESERVE" ? 0 : 1);
		},
	);
});
