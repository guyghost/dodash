import type { OrderIntent } from "@dodash/domain";
import type { DashboardPnlHistoryResult } from "@dodash/models";
import type { PaperPortfolio } from "@dodash/paper-execution";
import { describe, expect, it, vi } from "vitest";
import { parseAgentConfiguration } from "../src/configuration.js";
import { reconcilePaperOrder, submitPaperOrder } from "../src/paper-order-store.js";
import { TradingAgent, type TradingEnv } from "../src/trading-agent.js";
import { handleWorkerRequest } from "../src/worker.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {}, routeAgentRequest: vi.fn() }));

const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const cycleTime = (index: number) => 1_800_000_000_000 + Math.floor(index / 4) * 300_000;

const setup = () => {
	const { db, sql, storage } = createSqliteStorage();
	const agent: TradingAgent = Object.assign(Object.create(TradingAgent.prototype), {
		name: "history-fixture", env: {}, sql, paperSql: sql, ctx: { storage },
	});
	const token = "x".repeat(32);
	const env = {
		CONTROL_API_TOKEN: token,
		TRADING_AGENT: { getByName: () => ({ getPnlHistory: async (n: number) => agent.getPnlHistory(n) }) },
	} as unknown as TradingEnv;
	const read = async () => {
		const response = await handleWorkerRequest(new Request("https://agent.test/api/agents/history-fixture/pnl?limit=50", {
			headers: { authorization: `Bearer ${token}` },
		}), env);
		return { status: response.status, body: await response.json() as DashboardPnlHistoryResult };
	};
	// Exercise the real schema and both SQLite read paths.
	expect(agent.getPnlHistory(50)).toMatchObject({ ok: true, value: { cycles: [] } });
	const balances = new Map<string, PaperPortfolio>();
	const append = async (index: number, trade: boolean) => {
		const slot = index % products.length;
		const parsed = parseAgentConfiguration({
			productId: products[slot],
			strategyIds: ["breakout"],
			strategyOptions: { positionAware: true },
			broker: { feeBps: 0, slippageBps: 0, makerFeeBps: 0 },
		});
		if (!parsed.ok) throw new Error("invalid configuration");
		const { productId } = parsed.value;
		const candleClosedAt = cycleTime(index);
		const triggeredAt = candleClosedAt + slot * 1_000;
		const cycleId = `cycle-${index}`;
		const buy = Math.floor(index / 4) % 2 === slot % 2;
		const price = buy ? 100 : 101;
		const order: OrderIntent = {
			clientOrderId: `private-order-${index}`, decisionId: cycleId, productId,
			side: buy ? "BUY" : "SELL", type: "LIMIT", limitPrice: price, quantity: 1, strategyIds: ["breakout"],
		};
		const market = {
			productId,
			candles: [{ close: price }],
			valuationMark: { price, source: "HYPERLIQUID_CANDLE_CLOSE", timeframe: "FIVE_MINUTE", candleClosedAt, maxMarketStalenessMs: 300_000 },
		};
		const artifacts = trade ? { order, market } : { market };
		sql`INSERT INTO dodash_cycles (cycle_id, triggered_at, completed_at, phase, outcome, artifacts_json, product_id, updated_at)
			VALUES (${cycleId}, ${triggeredAt}, ${triggeredAt + 500}, 'persisting', ${trade ? "ORDER_CONFIRMED" : "NO_ACTION"},
				${JSON.stringify(artifacts)}, ${productId}, ${triggeredAt})`;
		if (!trade) return;
		sql`INSERT INTO dodash_orders (client_order_id, cycle_id, intent_json, status, product_id, created_at, updated_at)
			VALUES (${order.clientOrderId}, ${cycleId}, ${JSON.stringify(order)}, 'INTENT_PERSISTED', ${productId}, ${triggeredAt}, ${triggeredAt})`;
		const portfolio = balances.get(productId) ?? { cash: 10_000, positionQuantity: 0, averagePrice: 0 };
		const cycle = { cycleId, triggeredAt };
		const confirmed = await submitPaperOrder(sql, order, price, portfolio, cycle, parsed.value, productId);
		if (confirmed.status !== "CONFIRMED") throw new Error(confirmed.status);
		expect(await reconcilePaperOrder(sql, order, cycle, productId)).toEqual({ ok: true, value: confirmed });
		balances.set(productId, confirmed.portfolio);
	};
	return { db, read, append, balances };
};

describe("paper orders → SQLite → /pnl", () => {
	it("keeps the window distinct from all 56 executions and carries each pair independently", async () => {
		const { db, read, append, balances } = setup();
		for (let i = 0; i < 116; i++) await append(i, i < 56);
		const { status, body } = await read();
		expect(status).toBe(200);
		if (!body.ok) throw new Error(body.error.code);
		const { cycles, equityCurve } = body.value;
		expect(cycles).toHaveLength(50);
		const trades = cycles.filter((c) => c.side !== null);
		expect(trades).toHaveLength(25);
		expect(trades.at(-1)).toMatchObject({ cycleId: "cycle-31", realizedPnl: 1, fee: 0 });
		expect(trades.reduce((sum, item) => sum + (item.realizedPnl ?? 0), 0)).toBe(13);
		expect(db.prepare("SELECT COUNT(*) AS n FROM dodash_orders WHERE status = 'CONFIRMED'").get()).toEqual({ n: 56 });
		for (const product of products) {
			expect(balances.get(product)).toMatchObject({ cash: 10_007, positionQuantity: 0 });
			expect(equityCurve.findLast((p) => p.productId === product)?.equity).toBe(10_007);
		}
		expect(JSON.stringify(body)).not.toContain("private-order-");
	});

	it("fails the whole response if the joined order is assigned to another pair", async () => {
		const { db, read, append } = setup();
		await append(0, true);
		await append(1, true);
		db.exec("UPDATE dodash_orders SET product_id = 'SOL-USD' WHERE cycle_id = 'cycle-1'");
		expect(await read()).toEqual({
			status: 500,
			body: { ok: false, error: { code: "INVALID_ORDER_ROW" } },
		});
	});
});
