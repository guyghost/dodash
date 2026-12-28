import { STOP_DAY } from "@dodash/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	autonomousBook,
	autonomousCandles,
	autonomousRequest,
} from "./paper-stop-autonomous-fixture.mjs";
import { autonomousBatch } from "./paper-stop-autonomous-market.mjs";
import { createAutonomousTransport } from "./paper-stop-autonomous-transport.mjs";

const { startAt, firstDueAt, products, endAt } = STOP_DAY;
const slot = firstDueAt + 300000;
const allocation = {
	verified: true,
	costsKnown: true,
	egress: "unit-A",
	actualEgress: "unit-A",
	validFrom: startAt,
	validUntil: endAt + 120000,
	leaseUntil: endAt + 120000,
	unitsPerMinute: 192,
	otherUnitsPerMinute: 1008,
};
function attempts(slotAt = slot, family = "L2", revision = 1) {
	return products.map((productId) => ({
		family,
		productId,
		slotAt,
		reservedAt: slotAt,
		generation: 1,
		revision,
		parentHash: "a".repeat(64),
	}));
}
const books = attempts(),
	initial = attempts(firstDueAt, "CANDLE"),
	next = attempts(slot, "CANDLE", 2),
	group = [...next, ...books];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function setup(opts = {}) {
	const now = () => Date.now();
	const mock = autonomousRequest(startAt, now, () => ({
		stop: 100,
		quantity: 4,
	}));
	const params = {
		startAt,
		now,
		allocation,
		reserve: vi.fn((group) => structuredClone(group)),
		check: vi.fn(() => true),
		deliver: vi.fn(),
		halt: vi.fn(),
		request: vi.fn(mock),
		...opts,
	};
	return { ...params, mock, t: createAutonomousTransport(params) };
}
const advance = (ms) => vi.advanceTimersByTimeAsync(ms);
describe("P2.1z2 V2 injected transport", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(slot);
	});
	afterEach(() => vi.useRealTimers());
	it("collects the full first grid and unordered connector pairs without relabeling", async () => {
		vi.setSystemTime(firstDueAt);
		const { mock } = setup();
		const { t, deliver } = setup({
			request: async (...args) => {
				const index = products.indexOf(
					`${JSON.parse(args[1].body).req.coin}-USD`,
				);
				await wait((4 - index) * 20);
				return mock(...args);
			},
		});
		let previous = null;
		for (const entries of [initial, next]) {
			vi.setSystemTime(entries[0].slotAt);
			t.dispatch(entries);
			await advance(80);
			await t.drain();
			const calls = deliver.mock.calls.slice(-4);
			expect(calls.map(([a]) => a.productId)).toEqual([...products].reverse());
			const raw = calls.reverse().map(([, r]) => r.raw);
			expect(raw).toEqual(autonomousCandles(startAt, entries[0].revision));
			expect(
				autonomousBatch(startAt, entries[0].revision, raw, previous).close,
			).toBe(entries[0].slotAt - 60000);
			previous = raw;
		}
		expect(t.reason()).toBe(null);
	});
	it("reserves one canonical vector then prioritizes L2; queued handoffs and six further slots do not wait for a 30s candle", async () => {
		const { mock } = setup();
		const sent = [];
		let active = 0,
			peak = 0;
		const { t, reserve, deliver } = setup({
			request: async (...args) => {
				const query = JSON.parse(args[1].body);
				sent.push([query.type, Date.now() - slot]);
				peak = Math.max(peak, ++active);
				const response = await mock(...args);
				await wait(query.req ? 30000 : 100);
				active--;
				return response;
			},
		});
		t.dispatch(group);
		await advance(0);
		expect(reserve).toHaveBeenCalledExactlyOnceWith(group);
		expect(sent.map(([kind]) => kind)).toEqual([
			...Array(4).fill("l2Book"),
			"candleSnapshot",
			"candleSnapshot",
		]);
		await advance(100);
		expect(sent.slice(6)).toEqual([
			["candleSnapshot", 100],
			["candleSnapshot", 100],
		]);
		for (let i = 1; i <= 6; i++) {
			await advance(slot + i * 5000 - Date.now());
			t.dispatch(attempts(Date.now()));
			await advance(200);
		}
		await t.drain();
		expect(t.reason()).toBe(null);
		expect(peak).toBe(6);
		expect(deliver.mock.calls.filter(([a]) => a.family === "L2")).toHaveLength(
			28,
		);
		expect(
			deliver.mock.calls
				.filter(([a]) => a.family === "CANDLE")
				.map(([, r]) => [r.sentAt - slot, r.receivedAt - slot]),
		).toEqual([
			[0, 30000],
			[0, 30000],
			[100, 30100],
			[100, 30100],
		]);
	});
	it.each([500, 501])(
		"reserves two connections for other effects and applies the %i ms queue boundary",
		async (delay) => {
			const { mock } = setup();
			const request = vi.fn(async (...args) => {
				const response = await mock(...args);
				await wait(delay);
				return response;
			});
			const { t, deliver } = setup({ request, otherConnections: 2 });
			t.dispatch(group);
			await advance(499);
			expect(request).toHaveBeenCalledTimes(4);
			await advance(505);
			await t.drain();
			expect(request).toHaveBeenCalledTimes(delay === 500 ? 8 : 4);
			expect(t.reason()).toBe(delay === 500 ? null : "INCOMPLETE");
			if (delay === 500)
				expect(deliver.mock.calls.at(-1)[1].sentAt).toBe(slot + 500);
		},
	);
	it("waits for durable sync and re-read; synchronous guard can veto each handoff", async () => {
		const { t, request, halt } = setup({
			reserve: async (g) => {
				await wait(300);
				return g;
			},
			check: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
		});
		t.dispatch(group);
		await advance(299);
		expect(request).not.toHaveBeenCalled();
		await advance(1);
		await t.drain();
		expect(request).toHaveBeenCalledTimes(1);
		expect(request.mock.calls[0][1].signal.aborted).toBe(true);
		expect(halt).toHaveBeenCalledExactlyOnceWith("STOP");
	});
	it("does not deliver after 429 and cannot restart the failed group", async () => {
		const request = vi.fn(async () => ({ status: 429 }));
		const { t, halt, deliver } = setup({ request });
		t.dispatch(group);
		await t.drain();
		t.dispatch(group);
		t.close();
		expect(request).toHaveBeenCalledTimes(6);
		expect(halt).toHaveBeenCalledExactlyOnceWith("RATE_LIMIT");
		expect(deliver).not.toHaveBeenCalled();
	});
	it("retains the received work in order before a veto, ignoring the unresolved request", async () => {
		const { mock } = setup();
		const trace = [];
		const { t } = setup({
			request: async (...args) => {
				const index = products.indexOf(`${JSON.parse(args[1].body).coin}-USD`);
				await wait(40 - 10 * index);
				return mock(...args);
			},
			deliver: async (a) => {
				trace.push(a.productId);
				await wait(50);
			},
			halt: (code) => {
				t.close();
				trace.push(code);
			},
		});
		t.dispatch(books);
		await advance(31);
		expect(trace).toEqual([products[3]]);
		t.close();
		await advance(200);
		await t.drain();
		expect(trace).toEqual([products[3], products[2], products[1], "STOP"]);
	});
	it.each([
		["unverified", { allocation: null }, "BUDGET"],
		["restored debit", { history: books }, "BUDGET"],
		["reread", { reserve: () => [] }, "INVALID_JOURNAL"],
		[
			"lost ACK",
			{
				reserve: () => {
					throw Error();
				},
			},
			"INVALID_JOURNAL",
		],
	])("no departure on %s", async (_, opts, code) => {
		const { t, request, halt } = setup(opts);
		t.dispatch(group);
		await t.drain();
		expect(request).not.toHaveBeenCalled();
		expect(halt).toHaveBeenCalledExactlyOnceWith(code);
	});
	it("stops queued mutations when the first durable delivery fails", async () => {
		const deliver = vi.fn(async () => {
			await wait(5);
			throw Error("lost write");
		});
		const { t, halt } = setup({ deliver });
		t.dispatch(books);
		await advance(10);
		await t.drain();
		expect(deliver).toHaveBeenCalledTimes(1);
		expect(halt).toHaveBeenCalledExactlyOnceWith("UNCERTAIN");
	});
	it("rechecks the lease after durable synchronization and before handoff", async () => {
		const { t, request, halt } = setup({
			allocation: { ...allocation, leaseUntil: slot + 100 },
			reserve: async (g) => {
				await wait(100);
				return g;
			},
		});
		t.dispatch(books);
		await advance(100);
		await t.drain();
		expect(request).not.toHaveBeenCalled();
		expect(halt).toHaveBeenCalledExactlyOnceWith("EXPIRED");
	});
	it("propagates failure to persist the terminal, ignoring an uncooperative request", async () => {
		const { t } = setup({
			request: () => new Promise(() => {}),
			halt: () => {
				throw Error();
			},
		});
		t.dispatch(books);
		await advance(2001);
		await expect(t.drain()).rejects.toThrow("UNCERTAIN");
	});
	it("requires injected requests; no implicit network or unsafe header cap", () => {
		expect(() => setup({ request: undefined })).toThrow("INVALID_CONFIG");
		expect(() => setup({ otherConnections: 6 })).toThrow("INVALID_CONFIG");
	});
});

describe("P2.1z5 V3 collector transport", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(slot);
	});
	afterEach(() => vi.useRealTimers());
	function fixture(delay, options = {}) {
		const collector = {
			allocation: { ...allocation },
			reserve: vi.fn(),
			stop: vi.fn(),
			read: vi.fn(async (a, signal) => {
				const at = Date.now();
				const { slotAt, productId, family, revision } = a;
				const elapsed = delay(a);
				await wait(elapsed);
				signal.throwIfAborted();
				const raw =
					family === "CANDLE"
						? autonomousCandles(startAt, revision)[products.indexOf(productId)]
						: autonomousBook({ productId, stop: 100, quantity: 4 }, slotAt);
				return {
					response: Response.json(raw),
					earliestAt: at + 10,
					sentAt: at + 15,
					latestAt: at + 20,
					receivedAt: Date.now(),
				};
			}),
		};
		return {
			...setup({ request: undefined, collector, ...options }),
			collector,
		};
	}
	it("reserves the canonical group twice in order, sends L2 first, and collects the next slot while a 30s candle is outstanding", async () => {
		const { t, reserve, collector, deliver } = fixture((a) =>
			a.productId === products[0] && a.family === "CANDLE" ? 30010 : 100,
		);
		t.dispatch(group);
		await advance(0);
		expect(reserve).toHaveBeenCalledBefore(collector.reserve);
		expect(collector.reserve).toHaveBeenCalledExactlyOnceWith(group);
		expect(collector.reserve).toHaveBeenCalledBefore(collector.read);
		expect(collector.read.mock.calls.map(([a]) => a.family)).toEqual([
			"L2",
			"L2",
			"L2",
			"L2",
			"CANDLE",
			"CANDLE",
		]);
		await advance(5000);
		expect(deliver).toHaveBeenCalledTimes(7);
		t.dispatch(attempts(slot + 5000));
		await advance(100);
		expect(deliver).toHaveBeenCalledTimes(11);
		await advance(24910);
		await t.drain();
		expect(t.reason()).toBe(null);
		expect(deliver).toHaveBeenCalledTimes(12);
		expect(deliver.mock.calls.at(-1)[1]).toMatchObject({
			sentAt: slot + 20,
			receivedAt: slot + 30010,
		});
		expect(
			deliver.mock.calls
				.filter(([a]) => a.family === "CANDLE")
				.map(([, r]) => r.sentAt - slot),
		).toEqual([20, 120, 120, 20]);
	});
	it.each([480, 481])(
		"checks the last queued departures after %i ms plus collector uncertainty",
		async (delay) => {
			const { t, collector, deliver } = fixture(() => delay);
			t.dispatch(group);
			await advance(2 * delay);
			await t.drain();
			expect(collector.read).toHaveBeenCalledTimes(8);
			expect(t.reason()).toBe(delay === 480 ? null : "EXPIRED");
			expect(deliver).toHaveBeenCalledTimes(delay === 480 ? 8 : 6);
			if (delay === 480)
				expect(deliver.mock.calls.at(-1)[1].sentAt).toBe(slot + 500);
		},
	);
	it("retains the conservative departure debit at the rolling boundary", async () => {
		const { t, collector, halt } = fixture(() => 100);
		for (let i = 0; i < 12; i++) {
			t.dispatch(attempts(slot + 5000 * i, "L2", 2));
			await advance(5000);
		}
		t.dispatch(attempts(slot + 60000, "L2", 2));
		await t.drain();
		expect(t.reason()).toBe("BUDGET");
		expect(collector.read).toHaveBeenCalledTimes(48);
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith("BUDGET");
		expect(halt).toHaveBeenCalledExactlyOnceWith("BUDGET");
	});
	it("closes before a blocked confirmation can release any read, without awaiting stop", async () => {
		const gate = Promise.withResolvers();
		const { t, collector } = fixture(() => 50);
		collector.reserve.mockReturnValue(gate.promise);
		t.dispatch(group);
		await advance(0);
		t.close();
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith("STOP");
		await t.drain();
		gate.resolve();
		await advance(100);
		expect(collector.read).not.toHaveBeenCalled();
	});
	it("aborts timed-out buffered reads and stays terminal on late delivery", async () => {
		const { t, collector, deliver } = fixture(() => 2001);
		t.dispatch(books);
		await advance(2001);
		await t.drain();
		expect(collector.stop).toHaveBeenCalledExactlyOnceWith("INCOMPLETE");
		expect(deliver).not.toHaveBeenCalled();
		expect(
			collector.read.mock.calls.every(([, signal]) => signal.aborted),
		).toBe(true);
	});
});
