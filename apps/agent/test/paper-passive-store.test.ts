import type { PassiveObservation, PassiveOrder } from "@dodash/models";
import { describe, expect, it } from "vitest";
import {
	ensurePassiveSchema,
	observePassiveOrder,
	readPassiveReservations,
	reservePassiveOrder,
} from "../src/paper-passive-store.js";
import { createSqliteStorage } from "./sqlite-storage.js";

const candle = (low: number): PassiveObservation => ({
	kind: "UNIQUE",
	candle: {
		productId: "BTC-USD",
		start: 600_000,
		intervalMs: 300_000,
		open: 102,
		high: 104,
		low,
		close: 103,
	},
});

const setup = () => {
	const { sql, db, storage } = createSqliteStorage();
	db.exec(`
		CREATE TABLE dodash_cycles (
			cycle_id TEXT PRIMARY KEY, product_id TEXT, triggered_at INTEGER NOT NULL,
			completed_at INTEGER, outcome TEXT NOT NULL, phase TEXT NOT NULL,
			artifacts_json TEXT NOT NULL, error_json TEXT, updated_at INTEGER NOT NULL
		);
		CREATE TABLE dodash_orders (
			client_order_id TEXT PRIMARY KEY, product_id TEXT, cycle_id TEXT NOT NULL,
			intent_json TEXT NOT NULL, status TEXT NOT NULL, exchange_order_id TEXT,
			execution_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
		);
	`);
	ensurePassiveSchema(sql);
	ensurePassiveSchema(sql);
	const seed = (
		id = "a",
		productId = "BTC-USD",
		currentQuantity = 0,
		triggeredAt = 600_010,
	) => {
		const cycleId = `cycle-${id}`;
		const exit = currentQuantity > 0;
		const order: PassiveOrder = {
			productId,
			clientOrderId: id,
			quantity: 1,
			intervalMs: 300_000,
			decisionClose: 600_000,
			side: exit ? "SELL" : "BUY",
			limitPrice: exit ? 105 : 100,
			priorStop: exit ? { side: "LONG", stopLossPrice: 95 } : null,
		};
		const intent = {
			productId,
			clientOrderId: id,
			quantity: order.quantity,
			side: order.side,
			type: "LIMIT",
			limitPrice: order.limitPrice,
			decisionId: "decision",
			strategyIds: ["breakout"],
		};
		const projected = Math.abs(currentQuantity + (exit ? -1 : 1));
		const artifacts = {
			cycleId,
			triggeredAt,
			order: intent,
			risk: {
				status: "APPROVED",
				stopLossPrice: 95,
				takeProfitPrice: 110,
				projectedPositionNotional:
					projected <= 1e-12 ? 0 : projected * order.limitPrice,
				projectedGrossExposure: 105,
			},
			paperProtection: order.priorStop,
			market: {
				productId,
				timeframe: "FIVE_MINUTE",
				candles: [
					{
						start: 300_000,
						open: 100,
						close: 100,
						high: 101,
						low: 99,
						volume: 1,
					},
				],
			},
		};
		sql`INSERT INTO dodash_cycles VALUES (
			${cycleId}, ${productId}, ${triggeredAt}, NULL, 'RUNNING', 'persisting',
			${JSON.stringify(artifacts)}, NULL, ${triggeredAt}
		)`;
		sql`INSERT INTO dodash_orders VALUES (
			${id}, ${productId}, ${cycleId}, ${JSON.stringify(intent)}, 'INTENT_PERSISTED',
			NULL, NULL, ${triggeredAt}, ${triggeredAt}
		)`;
		const request = {
			cycleId,
			order,
			currentQuantity,
			decisionPrice: 100,
			makerFeeBps: 10,
		};
		const reserve = () => reservePassiveOrder(sql, storage, request);
		const observe = (
			observation: PassiveObservation,
			at = 900_000,
			quantity = currentQuantity,
		) =>
			observePassiveOrder(
				sql,
				storage,
				{ cycleId, productId, clientOrderId: id, currentQuantity: quantity },
				observation,
				at,
			);
		return { reserve, observe, request };
	};
	const writes = () => sql`SELECT total_changes() AS writes`;
	const read = () => readPassiveReservations(sql);
	return { sql, storage, db, seed, writes, read };
};

describe("passive reservation journal", () => {
	it("admits once per product, allows independent products and makes retries read-only", () => {
		const { sql, storage, seed, writes, read } = setup();
		const a = seed();
		const saved = a.reserve();
		expect(saved).toEqual({
			...a.request,
			convention: "NEXT_PRIMARY_CLOSE",
			resolution: null,
		});
		const before = writes();
		expect(a.reserve()).toEqual(saved);
		expect(
			reservePassiveOrder(sql, storage, { ...a.request, makerFeeBps: 11 }),
		).toBeNull();
		expect(writes()).toEqual(before);
		expect(seed("b").reserve()).toBeNull();
		expect(
			sql`SELECT status FROM dodash_orders WHERE client_order_id='b'`,
		).toEqual([{ status: "INTENT_PERSISTED" }]);
		const eth = seed("c", "ETH-USD").reserve();
		expect(eth).not.toBeNull();
		expect(read()).toEqual([saved, eth]);
	});

	it("rejects expired decisions, unprotected positions, invalid fees and exposure overflow", () => {
		const { sql, storage, seed, read } = setup();
		expect(seed("late", "BTC-USD", 0, 900_000).reserve()).toBeNull();
		const { request } = seed();
		for (const change of [
			{ currentQuantity: -1 },
			{ decisionPrice: 101 },
			{ makerFeeBps: -1 },
			{ order: { ...request.order, quantity: Number.MAX_VALUE } },
		]) {
			expect(
				reservePassiveOrder(sql, storage, { ...request, ...change }),
			).toBeNull();
		}
		expect(read()).toEqual([]);
		expect(sql`SELECT DISTINCT status FROM dodash_orders`).toEqual([
			{ status: "INTENT_PERSISTED" },
		]);
	});

	it.each([2, 1 + Number.EPSILON])(
		"accepts conservative or rounded risk and blocks expiry on a quantity mismatch at %s",
		(quantity) => {
			const { seed, read, writes } = setup();
			const a = seed("a", "BTC-USD", quantity);
			const saved = a.reserve();
			expect(saved).not.toBeNull();
			const before = writes();
			expect(a.observe(candle(101), 900_000, 0)).toBeNull();
			expect(writes()).toEqual(before);
			expect(read()).toEqual([saved]);
		},
	);

	it("requires the higher limit price when validating the remaining position", () => {
		const { db, seed, read } = setup();
		const a = seed("a", "BTC-USD", 2);
		db.exec(
			"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.risk.projectedPositionNotional', 100)",
		);
		expect(a.reserve()).toBeNull();
		expect(read()).toEqual([]);
	});

	it("waits without writing and expires only the original cycle, leaving no execution", () => {
		const { sql, seed, writes, read } = setup();
		const a = seed();
		a.reserve();
		const before = writes();
		expect(a.observe(candle(99), 899_999)).toEqual({ kind: "WAIT" });
		expect(writes()).toEqual(before);
		expect(a.observe(candle(101))).toEqual({
			kind: "EXPIRE",
			reason: "LIMIT_NOT_CROSSED",
		});
		expect(read()).toEqual([]);
		expect(sql`SELECT status, execution_json FROM dodash_orders`).toEqual([
			{ status: "EXPIRED", execution_json: null },
		]);
		expect(sql`SELECT outcome, completed_at FROM dodash_cycles`).toEqual([
			{ outcome: "ORDER_EXPIRED", completed_at: 900_000 },
		]);
		const next = seed("b").reserve();
		expect(next).not.toBeNull();
		expect(a.observe(candle(99))).toBeNull();
		expect(read()).toEqual([next]);
	});

	it.each([
		[candle(99), { kind: "FILL", price: 100, effectiveAt: 900_000 }],
		[candle(94), { kind: "CANCEL", reason: "PRIOR_STOP" }],
		[{ kind: "MISSING" }, { kind: "FAIL", reason: "MISSING_EXECUTION_CANDLE" }],
	] as const)(
		"freezes the first unresolved verdict for %j across replays",
		(observation, expected) => {
			const { seed, read, writes } = setup();
			const a = seed("a", "BTC-USD", expected.kind === "CANCEL" ? 1 : 0);
			const initial = a.reserve();
			expect(a.observe(observation)).toEqual(expected);
			const before = writes();
			expect(read()).toEqual([{ ...initial, resolution: expected }]);
			expect(a.observe(candle(101))).toEqual(expected);
			expect(a.reserve()?.resolution).toEqual(expected);
			expect(writes()).toEqual(before);
		},
	);

	it("rolls back both status changes if the reservation cannot be removed", () => {
		const { db, sql, seed, read } = setup();
		const a = seed();
		const saved = a.reserve();
		db.exec(`CREATE TRIGGER keep BEFORE DELETE ON dodash_passive_reservations
			BEGIN SELECT RAISE(IGNORE); END`);
		expect(a.observe(candle(101))).toBeNull();
		expect(read()).toEqual([saved]);
		expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([
			{ outcome: "RUNNING" },
		]);
		expect(sql`SELECT status FROM dodash_orders`).toEqual([
			{ status: "PASSIVE_PENDING" },
		]);
	});

	it("distinguishes an inaccessible journal from an empty one", () => {
		expect(readPassiveReservations(createSqliteStorage().sql)).toBeNull();
		expect(setup().read()).toEqual([]);
	});

	it.each([
		"DELETE FROM dodash_orders",
		"DELETE FROM dodash_cycles",
		"DELETE FROM dodash_passive_reservations",
		"UPDATE dodash_orders SET status = 'CONFIRMED'",
		"UPDATE dodash_orders SET intent_json = '{}'",
		"UPDATE dodash_orders SET exchange_order_id = 'exchange'",
		"UPDATE dodash_orders SET execution_json = '{}'",
		"UPDATE dodash_cycles SET completed_at = 800000",
		"UPDATE dodash_cycles SET error_json = '{}'",
		"UPDATE dodash_cycles SET triggered_at = triggered_at + 1",
		"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.risk.status', 'REJECTED')",
		"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.risk.projectedPositionNotional', 99)",
		"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.risk.projectedGrossExposure', 10)",
		"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.market.candles[0].close', 101)",
		"UPDATE dodash_cycles SET artifacts_json = json_set(artifacts_json, '$.order.side', 'SELL')",
		"UPDATE dodash_passive_reservations SET reservation_json = '{'",
		'UPDATE dodash_passive_reservations SET resolution_json = \'{"kind":"FILL","price":1,"effectiveAt":900000}\'',
	])(
		"fails closed without overwriting inconsistent evidence after %s",
		(corrupt) => {
			const { seed, db, writes, read } = setup();
			const a = seed();
			expect(a.reserve()).not.toBeNull();
			db.exec(corrupt);
			const before = writes();
			expect(read()).toBeNull();
			expect(a.observe(candle(101))).toBeNull();
			expect(a.reserve()).toBeNull();
			expect(writes()).toEqual(before);
		},
	);
});
