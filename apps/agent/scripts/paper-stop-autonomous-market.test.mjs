import { STOP_DAY } from "@dodash/models";
import { describe, expect, it, vi } from "vitest";
import {
	autonomousBook,
	autonomousCandles,
	autonomousRequest,
} from "./paper-stop-autonomous-fixture.mjs";
import {
	autonomousBatch,
	autonomousMarketBody,
	autonomousMarketUrl,
	createAutonomousMarket,
	decodeAutonomousMarketBytes,
	readAutonomousMarketBytes,
} from "./paper-stop-autonomous-market.mjs";
import { dayBatches } from "./paper-stop-day-engine.mjs";

const { startAt, products } = STOP_DAY;
const due = (revision) => startAt + revision * 300000 + 60000;
const slot = due(13);
const position = (productId) => ({ productId, stop: 101.75, quantity: 3 });
function attempts(family = "L2", slotAt = slot, revision = 13) {
	return products.map((productId) => ({
		family,
		slotAt,
		revision,
		productId,
		generation: 1,
		parentHash: "a".repeat(64),
		reservedAt: slotAt,
	}));
}
const eight = [...attempts("CANDLE"), ...attempts()];
function market(opts = {}) {
	const now = opts.now ?? (() => slot + 20);
	return createAutonomousMarket({
		startAt,
		now,
		request: autonomousRequest(startAt, now, position),
		reserve: (rows) => rows,
		check: () => true,
		...opts,
	});
}
const one = attempts().slice(0, 1);
function testError(market, code, entries = one) {
	return expect(Promise.all(market.dispatch(entries))).rejects.toThrow(code);
}
describe("P2.1z grid and offline source", () => {
	it("recreates all 288 day inputs exactly and extends a shifted day through revision 576", () => {
		const expected = dayBatches();
		let previous = null,
			shifted = null;
		const continuous = Date.UTC(2027, 2, 11);
		for (let r = 1; r <= 576; r++) {
			if (r <= 288) {
				const raw = autonomousCandles(startAt, r);
				expect(autonomousBatch(startAt, r, raw, previous)).toEqual(
					expected[r - 1],
				);
				previous = raw;
			}
			const raw = autonomousCandles(continuous, r);
			expect(autonomousBatch(continuous, r, raw, shifted).close).toBe(
				continuous + 300000 * r,
			);
			shifted = raw;
		}
	});
	it.each([
		"tradeCount",
		"format",
		"hole",
		"future",
		"ohlc",
		"product",
		"volume",
		"duplicate",
		"openCandle",
		"spoof",
		"truncated",
	])("rejects %s without normalizing the connector", (kind) => {
		const previous = autonomousCandles(startAt, 1),
			raw = autonomousCandles(startAt, 2);
		const [a, b] = raw[3];
		switch (kind) {
			case "tradeCount":
				a.n++;
				break;
			case "format":
				a.o = `0${a.o}`;
				break;
			case "hole":
				raw[3].shift();
				break;
			case "future":
				b.t += 300000;
				break;
			case "ohlc":
				b.h = "0.1";
				break;
			case "product":
				b.s = "ETH";
				break;
			case "volume":
				b.v = "-1";
				break;
			case "duplicate":
				raw.push(raw[0]);
				break;
			case "openCandle":
				b.T++;
				break;
			case "spoof":
				b.id = 1;
				break;
			case "truncated":
				previous[3].shift();
				break;
		}
		expect(() => autonomousBatch(startAt, 2, raw, previous)).toThrow(
			"INVALID_SOURCE",
		);
	});
	it("replays a 201-row launch, raw connectors and a multi-level contact using only anonymous requests", async () => {
		let t = due(1);
		const now = () => t + 20;
		const request = vi.fn(
			autonomousRequest(
				startAt,
				now,
				position,
				(p, at) => p.productId === "SOL-USD" && at === due(2),
			),
		);
		const m = market({ request, now });
		const first = await Promise.all(m.dispatch(attempts("CANDLE", t, 1)));
		t = due(2);
		const second = await Promise.all(
			m.dispatch([...attempts("CANDLE", t, 2), ...attempts("L2", t, 2)]),
		);
		expect(
			autonomousBatch(
				startAt,
				2,
				second.slice(0, 4).map((q) => q.raw),
				first.map((q) => q.raw),
			),
		).toEqual(dayBatches()[1]);
		for (const [i, id] of products.entries()) {
			expect(second[i + 4].raw).toEqual(
				autonomousBook(position(id), t, i === 2),
			);
			const init = request.mock.calls[i][1];
			expect(JSON.parse(init.body)).toEqual({
				type: "candleSnapshot",
				req: {
					coin: id.slice(0, -4),
					interval: "5m",
					startTime: startAt - 60000000,
					endTime: startAt + 299999,
				},
			});
			expect(JSON.parse(request.mock.calls[i + 8][1].body)).toEqual({
				type: "l2Book",
				coin: id.slice(0, -4),
			});
			expect(init.headers).toEqual({ "content-type": "application/json" });
		}
	});
});
describe("P2.1z transport boundaries", () => {
	it("refuses a replayed attempt across generations, even after cold recovery", async () => {
		const request = vi.fn();
		const m = market({ history: one, request });
		await testError(m, "BUDGET", [{ ...one[0], generation: 2 }]);
		expect(request).not.toHaveBeenCalled();
	});
	it("checks all reservations atomically before any network call", async () => {
		const request = vi.fn();
		const m = market({ history: attempts().slice(-1), request });
		await testError(m, "BUDGET", eight);
		expect(request).not.toHaveBeenCalled();
	});
	it("charges failed attempts over the exact sliding 60s, not UTC buckets", async () => {
		const history = Array.from({ length: 12 }, (_, i) =>
			attempts("L2", slot - 60000 + i * 5000),
		).flat();
		for (const a of history.slice(0, 4)) a.sentAt = a.slotAt + 21;
		await testError(market({ history }), "BUDGET");
		const m = market({ history, now: () => slot + 21 });
		expect(await Promise.all(m.dispatch(attempts()))).toHaveLength(4);
	});
	it("rejects rolling candle overflow and forged daily rows and calls on recovery", () => {
		expect(() =>
			market({
				history: [...attempts("CANDLE", slot - 5000), ...attempts("CANDLE")],
			}),
		).toThrow("BUDGET");
		const n = STOP_DAY.maxCandlePosts / 4;
		const history = Array.from({ length: n }, (_, i) =>
			attempts("CANDLE", due(i + 1), i + 1),
		).flat();
		expect(() => market({ history })).not.toThrow();
		expect(() =>
			market({
				history: history.map((a) =>
					a.revision === n ? { ...a, revision: 1 } : a,
				),
			}),
		).toThrow("BUDGET");
		expect(() =>
			market({
				history: [
					...history.slice(0, -4),
					...attempts("CANDLE", due(n) - 60000),
					...history.slice(-4),
				],
			}),
		).toThrow("BUDGET");
	});
	it("does not backdate the queued two when initial connections take 501ms", async () => {
		let t = slot;
		const now = () => t;
		const mock = autonomousRequest(startAt, now, position);
		const request = vi.fn(async (...args) => {
			const response = await mock(...args);
			t = slot + 501;
			return response;
		});
		const m = market({ now, request });
		await testError(m, "INVALID_TIME", eight);
		expect(request).toHaveBeenCalledTimes(6);
	});
	it.each([
		"oversize",
		"malformed",
		"stale",
		"wrong-coin",
		"future",
		"crossed",
		"late",
		"http",
		"redirect",
	])("fails closed on %s", async (kind) => {
		let t = slot;
		const now = () => t;
		const request = vi.fn(() => {
			const raw = autonomousBook(position("BTC-USD"), slot);
			switch (kind) {
				case "oversize":
					return new Response(JSON.stringify(raw) + " ".repeat(262144));
				case "malformed":
					return new Response(Uint8Array.of(255));
				case "stale":
					raw.time -= 2001;
					break;
				case "wrong-coin":
					raw.coin = "ETH";
					break;
				case "future":
					raw.time++;
					break;
				case "crossed":
					raw.levels[1][0].px = "1";
					break;
				case "late":
					t += 2001;
					break;
				case "http":
					return new Response(null, { status: 503 });
				case "redirect":
					return new Response(null, { status: 302 });
			}
			return new Response(JSON.stringify(raw));
		});
		const m = market({ request, now });
		const code = ["late", "http", "redirect"].includes(kind)
			? "INCOMPLETE"
			: "INVALID_SOURCE";
		await testError(m, code);
		expect(() => m.dispatch(one)).toThrow(code);
		expect(request).toHaveBeenCalledTimes(1);
	});
	it("settles a hanging read even if the request ignores STOP", async () => {
		const started = Promise.withResolvers();
		const m = market({
			request: () => {
				started.resolve();
				return new Promise(() => {});
			},
		});
		const result = testError(m, "STOP");
		await started.promise;
		m.close();
		await result;
	});
	it("cancels a stalled stream at the absolute slot deadline", async () => {
		vi.useFakeTimers();
		try {
			const cancel = vi.fn();
			const m = market({
				request: () => new Response(new ReadableStream({ cancel })),
			});
			const result = testError(m, "INCOMPLETE");
			await vi.advanceTimersByTimeAsync(1981);
			await result;
			expect(cancel).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
describe("P2.1z reserved group", () => {
	it("rejects a mixed owner generation or parent before reservation", () => {
		const m = market();
		for (const a of [
			{ generation: 2 },
			{ parentHash: "0".repeat(64) },
			{ reservedAt: slot + 1 },
		])
			expect(() => m.dispatch(eight.with(7, { ...eight[7], ...a }))).toThrow(
				"INVALID_JOURNAL",
			);
	});
	it("accepts 256 KiB exactly and no more", async () => {
		const text = JSON.stringify(autonomousBook(position("BTC-USD"), slot));
		const request = () => new Response(text.padEnd(256 * 1024));
		expect(
			(await Promise.all(market({ request }).dispatch(one)))[0].raw,
		).toEqual(JSON.parse(text));
	});
	it.each([30000, 30001])(
		"measures a candle timeout from the real departure at %i ms",
		async (delay) => {
			let t = slot + 500;
			const now = () => t;
			const mock = autonomousRequest(startAt, now, position);
			const request = async (...args) => {
				const response = await mock(...args);
				t = slot + 500 + delay;
				return response;
			};
			const result = Promise.all(
				market({ request, now }).dispatch(attempts("CANDLE")),
			);
			if (delay === 30000) expect(await result).toHaveLength(4);
			else await expect(result).rejects.toThrow("INCOMPLETE");
		},
	);
	it("refuses unrequested fields in candle results before they reach the journal", async () => {
		const raw = autonomousCandles(startAt, 13);
		const request = async (_, options) => {
			const { coin } = JSON.parse(options.body).req;
			const rows = raw[products.indexOf(`${coin}-USD`)];
			rows[1].account = "unexpected";
			return new Response(JSON.stringify(rows));
		};
		await testError(market({ request }), "INVALID_SOURCE", attempts("CANDLE"));
	});
	it("requires an injected capability", () => {
		expect(() => market({ request: undefined })).toThrow("INVALID_CONFIG");
	});
	it("reserves all eight together and timestamps only six departures until headers free connections", async () => {
		let t = slot;
		const now = () => t;
		const sync = Promise.withResolvers(),
			gate = Promise.withResolvers(),
			firstSix = Promise.withResolvers();
		const mock = autonomousRequest(startAt, now, position);
		const request = vi.fn(async (...args) => {
			if (request.mock.calls.length === 6) firstSix.resolve();
			await gate.promise;
			return mock(...args);
		});
		const reserve = vi.fn(() => sync.promise);
		const m = market({ request, now, reserve });
		const result = Promise.all(m.dispatch(eight));
		expect(reserve).toHaveBeenCalledExactlyOnceWith(eight);
		expect(request).not.toHaveBeenCalled();
		expect(() => m.dispatch(one)).toThrow("BUDGET");
		sync.resolve(eight);
		await firstSix.promise;
		expect(request).toHaveBeenCalledTimes(6);
		t += 500;
		gate.resolve();
		expect((await result).map((q) => q.sentAt - slot)).toEqual([
			0, 0, 0, 0, 0, 0, 500, 500,
		]);
	});
	it.each(["late", "veto", "divergence", "rollback"])(
		"does not send after %s",
		async (kind) => {
			const request = vi.fn();
			const m = market({
				request,
				now: () => slot + (kind === "late" ? 501 : 0),
				check: () => kind !== "veto",
				reserve: (rows) => {
					if (kind === "rollback") throw Error("SQL");
					return kind === "divergence" ? [] : rows;
				},
			});
			await testError(
				m,
				kind === "late"
					? "INVALID_TIME"
					: kind === "veto"
						? "STOP"
						: "INVALID_JOURNAL",
			);
			expect(request).not.toHaveBeenCalled();
		},
	);
	it("aborts all requests on 429 including queued work", async () => {
		const request = vi.fn((_, { body }) =>
			JSON.parse(body).coin === "ETH"
				? new Response(null, { status: 429 })
				: new Promise(() => {}),
		);
		const m = market({ request });
		const results = await Promise.allSettled(m.dispatch(eight));
		expect(results.map((r) => r.reason.message)).toEqual(
			Array(8).fill("RATE_LIMIT"),
		);
		expect(request).toHaveBeenCalledTimes(6);
		expect(() => m.dispatch(one)).toThrow("RATE_LIMIT");
	});
});

describe("P2.1z5 V2 typed collector reader", () => {
	const allocation = {
		verified: true,
		egress: "unit-A",
		actualEgress: "unit-A",
		validFrom: startAt,
		validUntil: STOP_DAY.endAt + 120000,
		leaseUntil: STOP_DAY.endAt + 120000,
		costsKnown: true,
		unitsPerMinute: 192,
		otherUnitsPerMinute: 0,
	};
	function fixture(overrides = {}) {
		let at = slot + 10;
		const collector = {
			allocation: { ...allocation },
			reserve: vi.fn(),
			stop: vi.fn(),
			read: vi.fn(async (a) => {
				await Promise.resolve();
				const raw =
					a.family === "CANDLE"
						? autonomousCandles(startAt, a.revision)[
								products.indexOf(a.productId)
							]
						: autonomousBook(position(a.productId), slot);
				const receipt = {
					response: Response.json(raw),
					earliestAt: slot + 490,
					sentAt: slot + 495,
					latestAt: slot + 500,
					receivedAt: slot + 600,
					...overrides,
				};
				at = receipt.receivedAt + 4;
				return receipt;
			}),
		};
		return {
			collector,
			create: (opts = {}) =>
				market({
					now: () => at,
					request: undefined,
					collector,
					allocation,
					...opts,
				}),
		};
	}
	it("exports only the two anonymous request shapes, never a caller-selected endpoint or product", () => {
		expect(autonomousMarketUrl).toBe("https://api.hyperliquid.xyz/info");
		expect(autonomousMarketBody(startAt, one[0])).toEqual({
			type: "l2Book",
			coin: "BTC",
		});
		for (const r of [1, 2]) {
			const close = due(r) - 60000;
			expect(
				autonomousMarketBody(startAt, attempts("CANDLE", due(r), r)[0]),
			).toEqual({
				type: "candleSnapshot",
				req: {
					coin: "BTC",
					interval: "5m",
					startTime: close - (r === 1 ? 201 : 2) * 300000,
					endTime: close - 1,
				},
			});
		}
		for (const delta of [{ family: "account" }, { productId: "X-USD" }])
			expect(() =>
				autonomousMarketBody(startAt, { ...one[0], ...delta }),
			).toThrow("INVALID_JOURNAL");
	});
	it("shares a bounded byte reader and separates strict UTF-8/JSON decoding", async () => {
		const signal = new AbortController().signal;
		const bytes = await readAutonomousMarketBytes(
			new Response("[]".padEnd(262144)),
			signal,
		);
		expect(bytes.byteLength).toBe(262144);
		expect(decodeAutonomousMarketBytes(bytes)).toEqual([]);
		await expect(
			readAutonomousMarketBytes(new Response("x".repeat(262145)), signal),
		).rejects.toThrow("INVALID_SOURCE");
		expect(() => decodeAutonomousMarketBytes(Uint8Array.of(255))).toThrow(
			"INVALID_SOURCE",
		);
	});
	it("rejects ambiguous capabilities, allocation substitution, extra wire fields or late changes before owner debit", async () => {
		const { create, collector } = fixture();
		const reserve = vi.fn();
		expect(() => create({ request: vi.fn() })).toThrow("INVALID_CONFIG");
		expect(() => create({ collector: { ...collector, stop: null } })).toThrow(
			"INVALID_CONFIG",
		);
		expect(() =>
			create({ allocation: { ...allocation, unitsPerMinute: 193 } }),
		).toThrow("BUDGET");
		const m = create({ reserve });
		for (const key of ["url", "headers", "body"])
			expect(() => m.dispatch([{ ...one[0], [key]: "x" }])).toThrow(
				"INVALID_JOURNAL",
			);
		collector.allocation.actualEgress = "other";
		await testError(m, "BUDGET");
		expect(reserve).not.toHaveBeenCalled();
		expect(collector.read).not.toHaveBeenCalled();
	});
	it("requires exact owner confirmation then collector reservation before read; STOP during sync forbids a late effect", async () => {
		const { create, collector } = fixture();
		const gate = Promise.withResolvers();
		const m = create({ reserve: () => gate.promise });
		const result = testError(m, "STOP");
		m.close();
		gate.resolve(one);
		await result;
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith("STOP");
		expect(collector.reserve).not.toHaveBeenCalled();
		expect(collector.read).not.toHaveBeenCalled();
		const bad = fixture();
		await testError(bad.create({ reserve: () => [] }), "INVALID_JOURNAL");
		expect(bad.collector.reserve).not.toHaveBeenCalled();
	});
	it.each([
		"MISMATCH",
		"EXPIRED",
		"UNCERTAIN",
		"INVALID_CONFIG",
		"INVALID_SOURCE",
		"BUDGET",
		"WATCH_LOST",
		"RATE_LIMIT",
		"unknown",
	])("vetoes siblings and preserves the closed error code %s", async (code) => {
		const { create, collector } = fixture();
		collector.read.mockRejectedValue(Error(code));
		const m = create();
		const expected = code === "unknown" ? "UNCERTAIN" : code;
		await testError(m, expected, eight);
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith(expected);
		expect(collector.read).toHaveBeenCalledTimes(6);
		expect(() => m.dispatch(one)).toThrow(expected);
	});
	it("cannot dispatch after a lost collector reservation acknowledgment", async () => {
		const { create, collector } = fixture();
		collector.reserve.mockRejectedValueOnce(Error("UNCERTAIN"));
		await testError(create(), "UNCERTAIN");
		expect(collector.read).not.toHaveBeenCalled();
		expect(collector.stop).toHaveBeenCalledOnce();
	});
	it.each([
		{ earliestAt: slot + 9 },
		{ sentAt: slot + 501 },
		{ latestAt: slot + 501 },
		{ latestAt: slot + 494 },
		{ receivedAt: slot + 499 },
		{ earliestAt: slot + 1.5 },
	])(
		"requires the full possible departure interval to be causal and within 500ms: %j",
		async (delta) => {
			await testError(fixture(delta).create(), "INVALID_TIME");
		},
	);
	it("rejects a +501ms upper departure despite an earlier central timestamp", async () => {
		await testError(
			fixture({ earliestAt: slot + 489, latestAt: slot + 501 }).create(),
			"EXPIRED",
		);
	});
	it.each(["L2", "CANDLE"])(
		"checks %s exact deadline using complete receipt, not the later local decode time",
		async (family) => {
			const group = attempts(family);
			const receivedAt = slot + (family === "L2" ? 2000 : 30490);
			const result = await Promise.all(
				fixture({ receivedAt }).create().dispatch(group),
			);
			expect(result.map((r) => [r.sentAt, r.receivedAt])).toEqual(
				Array(4).fill([slot + 500, receivedAt]),
			);
			await testError(
				fixture({ receivedAt: receivedAt + 1 }).create(),
				"EXPIRED",
				group,
			);
		},
	);
	it("keeps 429 authoritative without receipt timing, including a failed stop acknowledgment", async () => {
		const { create, collector } = fixture();
		collector.read.mockResolvedValue({
			response: new Response(null, { status: 429 }),
		});
		collector.stop.mockImplementation(() => {
			throw Error("lost");
		});
		const m = create();
		await testError(m, "RATE_LIMIT", eight);
		expect(collector.read).toHaveBeenCalledTimes(6);
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith("RATE_LIMIT");
		expect(
			collector.read.mock.calls.every(([, signal]) => signal.aborted),
		).toBe(true);
	});
	it("handles untrusted response data and raw 429 without fallback", async () => {
		for (const [response, code] of [
			[Response.json({}), "INVALID_SOURCE"],
			[new Response(null, { status: 429 }), "RATE_LIMIT"],
		]) {
			const { create, collector } = fixture({ response });
			await testError(create(), code);
			expect(collector.stop).toHaveBeenCalledExactlyOnceWith(code);
		}
	});
});
