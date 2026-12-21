import type { ProductId } from "@dodash/domain";
import { describe, expect, it, vi } from "vitest";
import {
	type AgentConfiguration,
	projectProductSlotConfiguration,
} from "../src/configuration.js";
import {
	observePassiveOrder,
	readPassiveReservations,
	reservePassiveOrder,
} from "../src/paper-passive-store.js";
import {
	type CycleInvocationIdentity,
	INITIAL_AGENT_STATE,
	type TradingAgentState,
} from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import type { CycleArtifacts, TradingCycleEffects } from "../src/types.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {} }));

const permissions = { canTrade: true, canControl: true };
const decisionClose = 1_800_000_000_000;
const intervalMs = 60_000;
const identity = {
	cycleId: "cycle-btc",
	triggeredAt: decisionClose + 1_000,
	loadCycleId: null,
};
const body = {
	products: [{ productId: "BTC-USD" }, { productId: "ETH-USD" }],
	timeframe: "ONE_MINUTE",
	intervalSeconds: 60,
	executionStyle: "LIMIT_PASSIVE",
	portfolioRisk: { maxGrossExposure: 1_500, maxDailyLoss: 1_000 },
};

type Shell = Pick<
	TradingAgent,
	"startAgent" | "stopAgent" | "killAgent" | "resetAgent" | "onStart"
> & {
	state: TradingAgentState;
	runPortfolio(alarm: boolean, productId: ProductId): Promise<void>;
	createProductEffects(
		configuration: AgentConfiguration,
		identity: CycleInvocationIdentity,
	): TradingCycleEffects;
};

const setup = async () => {
	const { sql, db, storage } = createSqliteStorage();
	const fetch = vi.fn();
	const boot = (state: TradingAgentState): Shell =>
		Object.assign(Object.create(TradingAgent.prototype), {
			name: "paper-passive",
			env: { MARKET_DATA: { fetch }, INTERNAL_SERVICE_TOKEN: "x".repeat(32) },
			sql,
			paperSql: sql,
			ctx: { storage },
			state,
			setState(next: TradingAgentState) {
				this.state = next;
			},
			ensureIntervalSchedule: async () => ({ time: Date.now() + intervalMs }),
			removeIntervalSchedule: async () => undefined,
			emitOperatorSideEffects: () => undefined,
		});
	const agent = boot(INITIAL_AGENT_STATE);
	expect(await agent.startAgent(body, permissions)).toMatchObject({ ok: true });
	const session = agent.state.portfolioSession!;
	const [btc, eth] = session.configuration.products.map(
		(slot) => slot.productId,
	);
	if (!btc || !eth) throw new Error("Missing products");
	const projected = projectProductSlotConfiguration(session.configuration, btc);
	if (!projected.ok) throw new Error("Invalid configuration");
	const effects = agent.createProductEffects(projected.value, identity);
	const order = {
		productId: btc,
		clientOrderId: "limit-btc",
		decisionId: "decision",
		strategyIds: ["breakout"],
		type: "LIMIT",
		side: "BUY",
		quantity: 10,
		limitPrice: 99,
	} as const;
	const artifacts: CycleArtifacts = {
		cycleId: identity.cycleId,
		triggeredAt: identity.triggeredAt,
		order,
		market: {
			productId: btc,
			timeframe: "ONE_MINUTE",
			source: "coinbase",
			cached: false,
			candles: [
				{
					start: decisionClose - intervalMs,
					open: 100,
					close: 100,
					low: 99,
					high: 101,
					volume: 1,
				},
			],
		},
		risk: {
			status: "APPROVED",
			stopLossPrice: 95,
			takeProfitPrice: 110,
			projectedPositionNotional: 1_000,
			projectedGrossExposure: 1_000,
		},
	};
	expect(await effects.proposePortfolioRisk!(btc, 1_000)).toMatchObject({
		approved: true,
	});
	db.prepare(`INSERT INTO dodash_cycles
		(cycle_id, product_id, triggered_at, phase, outcome, artifacts_json, updated_at)
		VALUES (?, ?, ?, 'checkingRisk', 'RUNNING', ?, ?)`).run(
		identity.cycleId,
		btc,
		identity.triggeredAt,
		JSON.stringify(artifacts),
		identity.triggeredAt,
	);
	expect(
		await effects.persistOrderIntent(identity.cycleId, order),
	).toMatchObject({ ok: true });
	expect(readPassiveReservations(sql)).toEqual([]);
	// Seule la fixture émet une réservation. Le chemin standard reste immédiat.
	expect(
		reservePassiveOrder(sql, storage, {
			order: { ...order, decisionClose, intervalMs, priorStop: null },
			cycleId: identity.cycleId,
			currentQuantity: 0,
			decisionPrice: 100,
			makerFeeBps: 1,
		}),
	).not.toBeNull();
	const expire = () =>
		observePassiveOrder(
			sql,
			storage,
			{ ...order, cycleId: identity.cycleId, currentQuantity: 0 },
			{
				kind: "UNIQUE",
				candle: {
					productId: btc,
					start: decisionClose,
					intervalMs,
					open: 100,
					low: 100,
					high: 101,
					close: 100,
				},
			},
			decisionClose + intervalMs,
		);
	const restart = async () => {
		const restored = boot(structuredClone(agent.state));
		await restored.onStart();
		return restored;
	};
	return {
		agent,
		btc,
		eth,
		artifacts,
		order,
		effects,
		fetch,
		restart,
		expire,
		db,
		sql,
		boot,
	};
};

describe("paper portfolio with a durable passive order", () => {
	it("retains the floor after a restart and an exposure refresh, until expiry", async () => {
		const { btc, eth, fetch, restart, expire, sql } = await setup();
		const restored = await restart();
		const session = restored.state.portfolioSession!;
		const projected = projectProductSlotConfiguration(
			session.configuration,
			eth,
		);
		if (!projected.ok) throw new Error("Missing ETH");
		const propose = restored.createProductEffects(projected.value, identity)
			.proposePortfolioRisk!;
		expect(await propose(eth, 500)).toMatchObject({ approved: true });
		await restored.runPortfolio(true, btc);
		expect(fetch).not.toHaveBeenCalled();
		expect(
			restored.state.portfolioSession?.portfolio.context.exposure[btc],
		).toBe(0);
		expect(await propose(eth, 501)).toEqual({
			approved: false,
			reasonCode: "CONSOLIDATED_GROSS_EXPOSURE_LIMIT",
		});
		expect(expire()).toEqual({ kind: "EXPIRE", reason: "LIMIT_NOT_CROSSED" });
		expect(readPassiveReservations(sql)).toEqual([]);
		expect(await propose(eth, 1_500)).toMatchObject({ approved: true });
		expect(restored.state.portfolioSession?.products[btc]?.portfolio).toEqual(
			session.products[btc]?.portfolio,
		);
	});

	it.each(["stopAgent", "killAgent"] as const)(
		"allows %s but prevents reset or replacement",
		async (control) => {
			const { agent, boot, sql, expire } = await setup();
			expect(await agent[control](permissions)).toMatchObject({ ok: true });
			expect(agent.state.enabled).toBe(false);
			const stopped = agent.state;
			const blocked = { ok: false, error: { code: "INVALID_STATE" } };
			expect(await agent.resetAgent(permissions)).toEqual(blocked);
			expect(await agent.startAgent(body, permissions)).toEqual(blocked);
			expect(agent.state).toBe(stopped);
			const wiped = boot(INITIAL_AGENT_STATE);
			expect(
				await wiped.startAgent({ productId: "BTC-USD" }, permissions),
			).toEqual(blocked);
			expect(await wiped.resetAgent(permissions)).toEqual(blocked);
			expect(readPassiveReservations(sql)).toHaveLength(1);
			expect(expire()?.kind).toBe("EXPIRE");
			expect(await agent.resetAgent(permissions)).toMatchObject({ ok: true });
		},
	);

	it("preserves the original proof across stale writes and cleanup of unrelated failures", async () => {
		const { agent, btc, eth, effects, artifacts, order, db, sql } =
			await setup();
		const failure = agent.state.portfolioSession!.products[btc]!.machine;
		const failed = {
			...failure,
			context: { ...failure.context, outcome: "FAILED" as const },
		};
		expect(
			await effects.checkpoint({ ...artifacts, signals: [] }),
		).toMatchObject({ ok: false });
		expect(await effects.persistCycle(artifacts, failed)).toMatchObject({
			ok: false,
		});
		expect(
			await effects.persistOrderIntent("another", {
				...order,
				clientOrderId: "duplicate",
			}),
		).toMatchObject({ ok: false });
		expect(readPassiveReservations(sql)).toHaveLength(1);
		db.exec(`UPDATE dodash_cycles SET outcome = 'FAILED' WHERE cycle_id = 'cycle-btc';
			WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 405)
			INSERT INTO dodash_cycles(cycle_id, triggered_at, phase, outcome, artifacts_json, updated_at)
			SELECT 'dummy-' || i, ${decisionClose} + 2000 + i, 'persisting', 'FAILED', '{}', 0 FROM n`);
		expect(
			await effects.persistCycle(
				{ cycleId: "other", triggeredAt: decisionClose + 3_000 },
				failed,
			),
		).toMatchObject({ ok: true });
		expect(
			db
				.prepare(
					"SELECT count(*) AS n FROM dodash_cycles WHERE cycle_id LIKE 'dummy-%'",
				)
				.get()?.n,
		).toBeLessThan(405);
		expect(
			db
				.prepare("SELECT 1 FROM dodash_cycles WHERE cycle_id='cycle-btc'")
				.get(),
		).toBeDefined();
		expect(readPassiveReservations(sql)).toBeNull();
		expect(await effects.proposePortfolioRisk!(eth, 10)).toEqual({
			approved: false,
			reasonCode: "INVALID_PASSIVE_RESERVATIONS",
		});
	});

	it("blocks a resumed reduction even when it skips the price and portfolio checks", async () => {
		const { artifacts, order, effects, db, fetch } = await setup();
		if (artifacts.risk?.status !== "APPROVED")
			throw new Error("Missing risk proof");
		db.exec("UPDATE dodash_orders SET status = 'INTENT_PERSISTED'");
		const result = await effects.submitOrder(
			order,
			artifacts.risk,
			{ issuedAt: decisionClose, expiresAt: decisionClose + intervalMs },
			100,
			{ cash: 20_000, positionQuantity: -10, averagePrice: 100 },
			identity.triggeredAt,
		);
		expect(fetch).not.toHaveBeenCalled();
		expect(result.status).toBe("UNKNOWN");
		expect(
			db.prepare("SELECT execution_json FROM dodash_orders").get()
				?.execution_json,
		).toBeNull();
	});

	it("does not finalize a reserved cycle when a damaged order looks eligible for ordinary rejection", async () => {
		const { agent, btc, artifacts, order, effects, db } = await setup();
		const machine = agent.state.portfolioSession!.products[btc]!.machine;
		db.exec("UPDATE dodash_orders SET status = 'INTENT_PERSISTED'");
		const result = await effects.persistCycle(artifacts, {
			...machine,
			context: {
				...machine.context,
				cycleId: artifacts.cycleId,
				triggeredAt: artifacts.triggeredAt,
				clientOrderId: order.clientOrderId,
				outcome: "ORDER_REJECTED",
			},
		});
		expect(result.ok).toBe(false);
		expect(
			db.prepare("SELECT outcome, completed_at FROM dodash_cycles").get(),
		).toEqual({ outcome: "RUNNING", completed_at: null });
		expect(db.prepare("SELECT status FROM dodash_orders").get()?.status).toBe(
			"INTENT_PERSISTED",
		);
	});
});
