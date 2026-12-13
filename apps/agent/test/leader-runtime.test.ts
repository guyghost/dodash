import { TIMEFRAME_MILLISECONDS, type Timeframe } from "@dodash/domain";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { resolveRestoredPortfolioSession } from "../src/portfolio-runtime.js";
import { INITIAL_AGENT_STATE, type TradingAgentState } from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {} }));

const BTC = "BTC-USD";
const ALT = "AAVE-USD"; // sorts before BTC, so a plain lexical pass would be wrong
const START = 1_800_000_000_000;
const FIVE = TIMEFRAME_MILLISECONDS.FIVE_MINUTE;
const permissions = { canControl: true, canTrade: true };
const held = { cash: 9_900, positionQuantity: 1, averagePrice: 100 };

const configuration = (timeframe: Timeframe) => ({
	products: [ALT, BTC].map((productId) => ({ productId })),
	portfolioRisk: { maxGrossExposure: 20_000, maxDailyLoss: 2_000 },
	timeframe,
	intervalSeconds: TIMEFRAME_MILLISECONDS[timeframe] / 1_000,
	strategyIds: ["breakout"],
	strategyOptions: { positionAware: true },
	executionStyle: "LIMIT_PASSIVE",
	candleLimit: 30,
	indicators: { emaFastPeriod: 3, emaSlowPeriod: 5, trendStrengthPeriod: 3, adxWarmupMultiplier: 3 },
});

// Only the Worker bindings, SDK storage boundary and clock are substituted.
// The agent runs both XState machines, the Prolog indicators and SQLite orders.
const start = async ({
	timeframe = "FIVE_MINUTE",
	stop = false,
	breakout = false,
}: {
	timeframe?: Timeframe;
	stop?: boolean;
	breakout?: boolean;
} = {}) => {
	const now = vi.spyOn(Date, "now").mockReturnValue(START + TIMEFRAME_MILLISECONDS[timeframe] + 8_500);
	const { db, sql, storage } = createSqliteStorage();
	onTestFinished(() => {
		now.mockRestore();
	});
	const fetches: string[] = [];
	const fetch = async (url: string, init: RequestInit) => {
		const request = JSON.parse(String(init.body)) as {
			productId: string;
			timeframe: Timeframe;
			end: number;
			limit: number;
		};
		const { productId, end, limit } = request;
		const meta = { productId, source: "hyperliquid", cached: false };
		if (url.endsWith("/ticker")) return Response.json({ ...meta, observedAt: Date.now(), price: 100 });
		fetches.push(productId);
		const candles = Array.from({ length: limit }, (_, index) => {
			const back = limit - index - 1;
			const start = end * 1_000 - back * TIMEFRAME_MILLISECONDS[request.timeframe];
			if (breakout && productId === ALT && back === 0) {
				return { start, open: 100.1, high: 100.55, low: 100.05, close: 100.5, volume: 100 };
			}
			const close = productId === BTC ? 100 + back : breakout ? 100 + (back % 2 ? 0.1 : -0.1) : 100;
			return {
				start,
				open: close,
				close,
				high: close + 0.1,
				low: stop && productId === ALT && back === 0 ? 97 : close - 0.1,
				volume: 100,
			};
		});
		return Response.json({ ...meta, candles, timeframe: request.timeframe });
	};
	const agent = Object.assign(Object.create(TradingAgent.prototype), {
		name: "paper-btc",
		env: { INTERNAL_SERVICE_TOKEN: "x".repeat(32), MARKET_DATA: { fetch } },
		state: INITIAL_AGENT_STATE,
		setState(next: TradingAgentState) {
			this.state = next;
		},
		sql,
		paperSql: sql,
		ctx: { storage },
		ensureIntervalSchedule: async () => ({ time: Date.now() + FIVE }),
		emitOperatorSideEffects: () => undefined,
	}) as Pick<TradingAgent, "startAgent" | "stopAgent"> & {
		state: TradingAgentState;
		runPortfolio(alarm: boolean, productId?: string): Promise<void>;
	};

	expect(await agent.startAgent(configuration(timeframe), permissions)).toMatchObject({ ok: true });
	const session = agent.state.portfolioSession!;
	if (!breakout) {
		agent.state = {
			...agent.state,
			portfolioSession: {
				...session,
				products: {
					...session.products,
					[ALT]: { ...session.products[ALT]!, portfolio: held, lastTradeAt: START - FIVE },
				},
			},
		};
	}
	const product = (id: string) => agent.state.portfolioSession!.products[id]!;
	const orders = () => sql`SELECT status, json_extract(intent_json, '$.type') AS type,
		json_extract(intent_json, '$.side') AS side FROM dodash_orders WHERE product_id = ${ALT}`;
	return { agent, now, fetches, product, orders, db };
};

describe("paper leader in multi-product cycles (INV-AR15, INV-AR17)", () => {
	it("reads the fresh BTC snapshot before AAVE and closes on the same candle only", async () => {
		const { agent, product, orders, fetches } = await start();
		await agent.runPortfolio(true);
		expect(fetches).toEqual([BTC, ALT]);
		expect(product(BTC).previousIndicators?.candleClosedAt).toBe(START);
		expect(product(BTC).machine.context.lastDecisionCandleClosedAt).toBe(START + FIVE);
		expect(product(ALT).portfolio.positionQuantity).toBe(0);
		expect(orders()).toEqual([{ status: "CONFIRMED", side: "SELL", type: "LIMIT" }]);
	});

	it("gives a local stop priority over a fresh BTC reversal", async () => {
		const { agent, orders } = await start({ stop: true });
		await agent.runPortfolio(true);
		expect(orders()).toEqual([{ status: "CONFIRMED", side: "SELL", type: "MARKET" }]);
	});

	it("ignores a retained BTC snapshot if the active configuration no longer includes BTC", async () => {
		const { agent, product, orders } = await start();
		await agent.runPortfolio(true, BTC);
		const session = agent.state.portfolioSession!;
		agent.state = {
			...agent.state,
			portfolioSession: {
				...session,
				configuration: {
					...session.configuration,
					products: session.configuration.products.filter((slot) => slot.productId !== BTC),
				},
			},
		};
		await agent.runPortfolio(true, ALT);
		expect(product(ALT).machine.context.outcome).toBe("NO_ACTION");
		expect(product(ALT).portfolio).toEqual(held);
		expect(orders()).toEqual([]);
	});

	it("does not attribute the previous BTC decision to a duplicate alarm on the same candle", async () => {
		const { agent, now, product, orders } = await start();
		await agent.runPortfolio(true, BTC);
		const first = product(BTC).machine.context;
		expect(first.indicatorsId).not.toBeNull();
		now.mockReturnValue(START + FIVE + 12_000);
		await agent.runPortfolio(true);
		const second = product(BTC).machine.context;
		expect(second.cycleId).not.toBe(first.cycleId);
		expect(second.indicatorsId).toBeNull();
		expect(second.lastDecisionCandleClosedAt).toBe(first.lastDecisionCandleClosedAt);
		expect(product(BTC).previousIndicators?.snapshotId).toBe(first.indicatorsId);
		expect(product(ALT).portfolio).toEqual(held);
		expect(orders()).toEqual([]);
	});

	it("retains a completed BTC decision across portfolio restoration without refetching BTC", async () => {
		const { agent, now, orders, fetches } = await start();
		await agent.runPortfolio(true, BTC);
		const restored = resolveRestoredPortfolioSession(
			JSON.parse(JSON.stringify(agent.state.portfolioSession)),
		);
		if (!restored.ok) throw new Error(restored.reason);
		agent.state = { ...agent.state, portfolioSession: restored.session };
		now.mockReturnValue(START + FIVE + 12_000);
		await agent.runPortfolio(true, ALT);
		expect(fetches).toEqual([BTC, ALT]);
		expect(orders()).toEqual([{ status: "CONFIRMED", side: "SELL", type: "LIMIT" }]);
	});

	it.each([0, -FIVE])(
		"filters a flat breakout only for the matching BTC close (offset %i)",
		async (offset) => {
			const { agent, now, product, orders } = await start({ breakout: true });
			now.mockReturnValue(START + FIVE + offset + 8_500);
			await agent.runPortfolio(true, BTC);
			now.mockReturnValue(START + FIVE + 10_000);
			await agent.runPortfolio(true, ALT);
			expect(product(ALT).machine.context.outcome).toBe(offset === 0 ? "NO_ACTION" : "ORDER_CONFIRMED");
			expect(orders()).toEqual(offset === 0 ? [] : [{ status: "CONFIRMED", side: "BUY", type: "LIMIT" }]);
		},
	);

	it.each([-FIVE, FIVE])("ignores an otherwise valid BTC reversal at offset %i", async (offset) => {
		const { agent, now, product, orders, fetches } = await start();
		now.mockReturnValue(START + FIVE + offset + 8_500);
		await agent.runPortfolio(true, BTC);
		expect(product(BTC).previousIndicators?.candleClosedAt).toBe(START + offset);
		now.mockReturnValue(START + FIVE + 8_500);
		await agent.runPortfolio(true, ALT);
		expect(fetches).toEqual([BTC, ALT]);
		expect(product(ALT).machine.context.outcome).toBe("NO_ACTION");
		expect(product(ALT).portfolio).toEqual(held);
		expect(orders()).toEqual([]);
	});

	it.each([false, true])(
		"discards BTC after persistence failure and preserves a local stop (%s)",
		async (stop) => {
			const { agent, db, product, orders } = await start({ stop });
			db.exec(`CREATE TRIGGER reject_btc BEFORE UPDATE ON dodash_cycles
			WHEN NEW.product_id='BTC-USD' AND NEW.outcome <> 'RUNNING'
			BEGIN SELECT RAISE(FAIL, 'BTC write failed'); END;`);
			await agent.runPortfolio(true);
			expect(product(BTC).machine.value).toBe("failed");
			expect(product(ALT).portfolio.positionQuantity).toBe(stop ? 0 : 1);
			if (!stop) {
				expect(product(ALT).machine.context.paperProtection).toMatchObject({
					side: "LONG",
					averagePrice: 100,
					enteredAt: START - FIVE,
				});
			}
			expect(orders()).toEqual(stop ? [{ status: "CONFIRMED", side: "SELL", type: "MARKET" }] : []);
		},
	);

	it.each([false, true])(
		"does not reuse the one-minute candle after restart on the five-minute grid (stop=%s)",
		async (stop) => {
			const { agent, now, product, orders } = await start({ timeframe: "ONE_MINUTE", stop });
			await agent.runPortfolio(true, BTC);
			expect(product(BTC).previousIndicators?.candleClosedAt).toBe(START);
			expect(await agent.stopAgent(permissions)).toMatchObject({ ok: true });
			now.mockReturnValue(START + FIVE + 8_500);
			expect(await agent.startAgent(configuration("FIVE_MINUTE"), permissions)).toMatchObject({ ok: true });
			expect(product(BTC).machine.context.lastDecisionCandleClosedAt).toBe(
				START + TIMEFRAME_MILLISECONDS.ONE_MINUTE,
			);
			expect(product(ALT).portfolio).toEqual(held);
			await agent.runPortfolio(true, ALT);
			expect(product(ALT).portfolio.positionQuantity).toBe(stop ? 0 : 1);
			if (!stop) {
				expect(product(ALT).machine.context.paperProtection).toMatchObject({
					side: "LONG",
					averagePrice: 100,
					enteredAt: START - FIVE,
				});
			}
			expect(orders()).toEqual(stop ? [{ status: "CONFIRMED", side: "SELL", type: "MARKET" }] : []);
		},
	);
});
