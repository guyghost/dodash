import { readFileSync } from "node:fs";
import type { Candle, OrderIntent } from "@dodash/domain";
import { afterEach, expect, it, vi } from "vitest";
import { parseAgentConfiguration } from "../src/configuration.js";
import { PaperEvidenceStore } from "../src/paper-cycle-evidence.js";
import { submitPaperOrder } from "../src/paper-order-store.js";
import { PassiveStore } from "../src/passive-store.js";
import type { CycleArtifacts } from "../src/types.js";
import { createSqliteStorage } from "./sqlite-storage.js";

const D = 300000,
	T = 86400000 - D;
const decision = {
	start: T - D,
	open: 100,
	low: 98,
	high: 102,
	close: 100,
	volume: 1,
};
const next = { ...decision, start: T, high: 999, low: 1 };
afterEach(() => vi.restoreAllMocks());
function setup(
	held = 0,
	side: "BUY" | "SELL" = "BUY",
	quantity = 1,
	prior = true,
	productId = "BTC-USD",
	bar = decision,
	price = 100,
) {
	const at = bar.start + D;
	const clock = vi.spyOn(Date, "now").mockReturnValue(at + 10);
	const parsed = parseAgentConfiguration({
		productId,
		timeframe: "FIVE_MINUTE",
		executionStyle: "LIMIT_PASSIVE",
		strategyOptions: { positionAware: true },
		passiveExecution: "NEXT_PRIMARY_CLOSE",
		broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
	});
	if (!parsed.ok) throw Error(parsed.error.code);
	const c = parsed.value;
	const { sql, storage, db } = createSqliteStorage();
	db.exec(
		`CREATE TABLE dodash_cycles(cycle_id TEXT PRIMARY KEY,triggered_at INTEGER,completed_at INTEGER,phase TEXT,outcome TEXT,artifacts_json TEXT,product_id TEXT,updated_at INTEGER);CREATE TABLE dodash_orders(client_order_id TEXT PRIMARY KEY,cycle_id TEXT,intent_json TEXT,status TEXT,exchange_order_id TEXT,execution_json TEXT,product_id TEXT,updated_at INTEGER)`,
	);
	const e = new PaperEvidenceStore(sql, "agent");
	e.ensureSchema();
	const onSettlement = vi.fn();
	const restore = () =>
		new PassiveStore(sql, e, storage.transactionSync, onSettlement);
	const store = restore();
	store.ensureSchema();
	const order: OrderIntent = {
		clientOrderId: "o",
		productId: c.productId,
		side,
		quantity,
		decisionId: "decision:c",
		strategyIds: c.strategyIds,
		type: "LIMIT",
		limitPrice: price,
	};
	const market = {
		source: "coinbase" as const,
		cached: false,
		timeframe: c.timeframe,
		productId: c.productId,
		candles: [bar],
	};
	const portfolio = {
		cash: 10000,
		positionQuantity: held,
		averagePrice: held ? price : 0,
	};
	const a: CycleArtifacts = {
		cycleId: "c",
		triggeredAt: at + 1,
		order,
		market,
		passiveExecution: "NEXT_PRIMARY_CLOSE",
		allocation: {
			decisionId: order.decisionId,
			orders: [order],
			outcome: "ALLOCATED",
			netQuantities: {},
		},
		risk: {
			status: "APPROVED",
			stopLossPrice: 95,
			takeProfitPrice: 105,
			projectedPositionNotional: 100,
			projectedGrossExposure: 100,
		},
		paperProtection:
			held && prior
				? {
						side: held > 0 ? "LONG" : "SHORT",
						averagePrice: price,
						enteredAt: at - D,
						extremePrice: price,
						stopLossPrice: price * (held > 0 ? 0.95 : 1.05),
						takeProfitPrice: price * (held > 0 ? 1.05 : 0.95),
					}
				: null,
	};
	e.checkpoint(a, c, held);
	sql`INSERT INTO dodash_cycles VALUES('c',${a.triggeredAt},NULL,'submittingOrder','RUNNING',${JSON.stringify(a)},NULL,0)`;
	sql`INSERT INTO dodash_orders VALUES('o','c',${JSON.stringify(order)},'INTENT_PERSISTED',NULL,NULL,NULL,0)`;
	const accept = (available = 10000) =>
		store.accept(a, c, portfolio, available, true);
	const settle = (candles: Candle[] = [next], now = at + D) => {
		clock.mockReturnValue(now + 3);
		return restore().settle(
			{ cycleId: "wake", triggeredAt: now, market: { ...market, candles } },
			c,
			portfolio,
			now,
		);
	};
	return {
		onSettlement,
		store,
		restore,
		accept,
		settle,
		sql,
		db,
		a,
		c,
		portfolio,
		order,
		e,
		storage,
	};
}
it("PR1/4 admission atomique, collision et réponse perdue", async () => {
	const { db, accept, restore, sql, a, order, c, portfolio } = setup();
	expect(
		(await submitPaperOrder(sql, order, 100, portfolio, a, c)).status,
	).toBe("UNKNOWN");
	db.exec(
		`CREATE TRIGGER fault BEFORE UPDATE ON dodash_paper_evidence BEGIN SELECT RAISE(ABORT,'fault'); END`,
	);
	expect(accept()).toMatchObject({
		status: "UNKNOWN",
		error: { code: "PERSISTENCE_FAILURE" },
	});
	expect(sql`SELECT status FROM dodash_orders`).toEqual([
		{ status: "INTENT_PERSISTED" },
	]);
	db.exec("DROP TRIGGER fault");
	expect(accept(100).status).toBe("LIMIT_ACCEPTED");
	expect(accept(0).status).toBe("LIMIT_ACCEPTED");
	expect(restore().pending("c", order)).toBe(true);
	expect(() => restore().pending("c", { ...order, quantity: 2 })).toThrow(
		"CONFLICTING_INTENT",
	);
	expect(restore().contribution("BTC-USD", 0, 101)).toBe(101);
	expect(sql`SELECT completed_at,outcome FROM dodash_cycles`).toEqual([
		{ completed_at: null, outcome: "ORDER_PENDING" },
	]);
});
it("PR2/4 bougie unique à minuit, rollback, réveil tardif, reprise et CAS de révision", () => {
	const { accept, settle, store, restore, db, sql, order, onSettlement } =
		setup();
	const market = { ...order, type: "MARKET" as const, limitPrice: null };
	expect(accept().status).toBe("LIMIT_ACCEPTED");
	expect(() => store.advanceMarket(market)).toThrow("PENDING_ORDER_EXISTS");
	expect(settle([next], T + D - 1)).toEqual({ ok: true, value: "WAIT" });
	expect(settle([{ ...next, start: T + D }])).toMatchObject({
		error: { code: "MISSING_EXECUTION_CANDLE", retryable: true },
	});
	expect(settle([next, next])).toMatchObject({
		error: { code: "INVALID_EXECUTION_CANDLE", retryable: false },
	});
	db.exec(
		`CREATE TRIGGER fault BEFORE UPDATE ON dodash_paper_evidence BEGIN SELECT RAISE(ABORT,'fault'); END`,
	);
	expect(settle()).toMatchObject({ error: { code: "PERSISTENCE_FAILURE" } });
	expect(store.latestBook("BTC-USD")).toBeNull();
	expect(store.blocked()).toBe(true);
	expect(onSettlement).not.toHaveBeenCalled();
	db.exec("DROP TRIGGER fault");
	expect(settle([next, { ...next, start: T + D }], T + 2 * D).ok).toBe(true);
	store.cancel("KILL_SWITCH_ENGAGED");
	store.prune("c");
	const book = restore().latestBook("BTC-USD");
	expect(book).toMatchObject({
		revision: 1,
		lastTradeAt: T + D,
		portfolio: { positionQuantity: 1, cash: 9899.99 },
		paperProtection: { enteredAt: T + D, extremePrice: 100.01 },
	});
	expect(settle().ok).toBe(true);
	expect(onSettlement).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			cycleId: "c",
			effectiveAt: T + D,
			outcome: "ORDER_CONFIRMED",
		}),
	);
	store.applied("BTC-USD", 0);
	expect(store.latestBook("BTC-USD")).toEqual(book);
	store.applied("BTC-USD", 1);
	expect(store.latestBook("BTC-USD")).toBeNull();
	expect(store.blocked()).toBe(false);
	expect(sql`SELECT status FROM dodash_orders`).toEqual([
		{ status: "CONFIRMED" },
	]);
	store.advanceMarket(market);
	expect(store.revision("BTC-USD")).toBe(2);
});
it("PR4 une preuve falsifiée ne peut pas alimenter la mémoire", () => {
	const { accept, settle, sql, restore } = setup();
	accept();
	settle();
	sql`UPDATE dodash_orders SET execution_json=json_set(execution_json,'$.fill.executedAt',${T + 1})`;
	expect(() => restore().latestBook("BTC-USD")).toThrow("INVALID_FILL_PROOF");
});
it.each([1, -1])(
	"PR3 stop déjà actif prioritaire sur limite, position %i",
	(held) => {
		const { accept, settle, restore, sql } = setup(
			held,
			held > 0 ? "SELL" : "BUY",
		);
		expect(accept(0).status).toBe("LIMIT_ACCEPTED");
		expect(settle().ok).toBe(true);
		const reduction = restore().reduction("BTC-USD");
		expect(reduction).toMatchObject({
			type: "MARKET",
			quantity: 1,
			side: held > 0 ? "SELL" : "BUY",
		});
		expect(settle().ok).toBe(true);
		expect(restore().reduction("BTC-USD")).toEqual(reduction);
		expect(sql`SELECT status,execution_json FROM dodash_orders`).toEqual([
			{ status: "CANCELLED", execution_json: null },
		]);
		restore().finishReduction("BTC-USD", "other", "RISK_REJECTED");
		expect(restore().blocked()).toBe(true);
		sql`INSERT INTO dodash_cycles VALUES('wake',1,2,'completed','RISK_REJECTED',${JSON.stringify({ order: reduction })},NULL,2)`;
		restore().finishReduction("BTC-USD", "wake", "RISK_REJECTED");
		expect(restore().blocked()).toBe(false);
	},
);
it.each([
	["BUY", 1, 3],
	["SELL", 1, 1],
	["SELL", 3, -1],
] as const)(
	"PR2 renfort, réduction, inversion %s %i",
	(side, quantity, expected) => {
		const { accept, settle, store } = setup(2, side, quantity);
		expect(accept().status).toBe("LIMIT_ACCEPTED");
		expect(settle([{ ...next, high: 102, low: 98 }]).ok).toBe(true);
		expect(store.latestBook("BTC-USD")).toMatchObject({
			portfolio: { positionQuantity: expected },
			paperProtection: {
				enteredAt: expected === 1 ? T - D : T + D,
				side: expected > 0 ? "LONG" : "SHORT",
			},
		});
	},
);
it.each([
	"STOP_REQUESTED",
	"KILL_SWITCH_ENGAGED",
	"PERMISSION_REVOKED",
] as const)("PR3 contrôle durable %s avant contact", (reason) => {
	const { accept, store, sql, settle } = setup();
	accept();
	store.cancel(reason);
	store.cancel(reason);
	expect(settle().ok).toBe(true);
	expect(store.blocked()).toBe(false);
	expect(sql`SELECT execution_json,status FROM dodash_orders`).toEqual([
		{ execution_json: null, status: "CANCELLED" },
	]);
});
it("PR1 archive : deux entrées sans contact, sortie XRP sans preuve puis stop hypothétique explicite", () => {
	const fills: Array<{
		productId: string;
		side: "BUY" | "SELL";
		quantity: number;
		type: string;
		limitPrice: number;
		decision: Candle;
		next: Candle;
		expected: { positionQuantity: number };
	}> = JSON.parse(
		readFileSync(
			new URL(
				"../../../docs/analysis/evidence-paper-2026-12-13/fills.json",
				import.meta.url,
			),
			"utf8",
		),
	);
	const rows = fills.filter(
		(f) =>
			f.type === "LIMIT" &&
			f.next &&
			(f.side === "BUY"
				? f.next.low > f.limitPrice
				: f.next.high < f.limitPrice),
	);
	expect(rows).toHaveLength(3);
	for (const f of rows) {
		const fixture = (prior: boolean) =>
			setup(
				f.expected.positionQuantity === 0 ? -f.quantity : 0,
				f.side,
				f.quantity,
				prior,
				f.productId,
				{ ...f.decision, volume: 1 },
				f.limitPrice,
			);
		if (f.expected.positionQuantity === 0)
			expect(fixture(false).accept()).toMatchObject({
				status: "REJECTED",
				error: { detail: "MISSING_PRIOR_STOP" },
			});
		const { accept, settle, sql, store } = fixture(true);
		expect(accept().status).toBe("LIMIT_ACCEPTED");
		expect(settle([{ ...f.next, volume: 1 }]).ok).toBe(true);
		expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([
			{ outcome: "ORDER_EXPIRED" },
		]);
		expect(store.latestBook(f.productId)).toBeNull();
		expect(store.blocked()).toBe(false);
	}
});
