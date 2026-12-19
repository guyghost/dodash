import type { OrderIntent } from "@dodash/domain";
import { checkRisk } from "@dodash/risk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type AgentConfiguration,
	parseAgentConfiguration,
	parseMultiProductAgentConfiguration,
} from "../src/configuration.js";
import { createTradingMachineSession } from "../src/machine-session.js";
import {
	createPortfolioMachineSession,
	initialProductRuntime,
} from "../src/portfolio-runtime.js";
import {
	INITIAL_AGENT_STATE,
	type CycleInvocationIdentity,
	type TradingAgentState,
} from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import type {
	CycleArtifacts,
	MarketSnapshot,
	TradingCycleEffects,
} from "../src/types.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {} }));
const duration = 300_000;
const close = Date.UTC(2026, 11, 19, 23, 55);
const permissions = { canControl: true, canTrade: true };
const options = {
	timeframe: "FIVE_MINUTE",
	executionStyle: "LIMIT_PASSIVE",
	passiveExecution: "NEXT_PRIMARY_CLOSE",
	strategyIds: ["breakout"],
	strategyOptions: { positionAware: true },
	broker: { feeBps: 6, makerFeeBps: 1, slippageBps: 2 },
};
const limits = { maxGrossExposure: 150, maxDailyLoss: 500 };
const market = (
	config: AgentConfiguration,
	at: number,
	low = 98,
): MarketSnapshot => ({
	productId: config.productId,
	source: "hyperliquid",
	cached: false,
	timeframe: "FIVE_MINUTE",
	candles: [
		{ start: at - duration, open: 100, high: 101, low, close: 100, volume: 1 },
	],
	valuationMark: {
		source: "HYPERLIQUID_CANDLE_CLOSE",
		price: 100,
		timeframe: "FIVE_MINUTE",
		candleClosedAt: at,
		maxMarketStalenessMs: 300_000,
	},
});

type Shell = Pick<
	TradingAgent,
	"resetAgent" | "stopAgent" | "killAgent" | "startAgent" | "onStart"
> & {
	state: TradingAgentState;
	ensureTradingPersistenceSchema(): void;
	setState(next: TradingAgentState): void;
	runCurrent(alarm: boolean): Promise<void>;
	runPortfolio(alarm: boolean, productId: string): Promise<void>;
	createEffects(
		c: AgentConfiguration,
		id: CycleInvocationIdentity,
	): TradingCycleEffects;
	createProductEffects(
		c: AgentConfiguration,
		id: CycleInvocationIdentity,
	): TradingCycleEffects;
};

function setup(multi: boolean, protective = false) {
	const clock = vi.spyOn(Date, "now").mockReturnValue(close + 1);
	const { storage, sql } = createSqliteStorage();
	const product = (productId: string) => {
		const parsed = parseAgentConfiguration({ ...options, productId });
		if (!parsed.ok) throw Error(parsed.error.code);
		const config = parsed.value;
		const identity = {
			cycleId: `parent:${productId}`,
			triggeredAt: close + 1,
			loadCycleId: null,
		};
		const exiting = protective && productId === "BTC-USD";
		const order: OrderIntent = {
			productId: config.productId,
			clientOrderId: `order:${productId}`,
			decisionId: `decision:${productId}`,
			strategyIds: config.strategyIds,
			type: "LIMIT",
			side: exiting ? "SELL" : "BUY",
			limitPrice: exiting ? 101 : 99,
			quantity: 1,
		};
		const risk = checkRisk(
			order,
			{
				marketPrice: 100,
				currentPositionQuantity: exiting ? 1 : 0,
				otherExposureNotional: 0,
				dailyPnl: 0,
				lastTradeAt: null,
				now: close + 1,
				killSwitchActive: false,
			},
			config.risk,
		);
		if (!risk.ok || risk.value.status !== "APPROVED") throw Error("risk");
		const artifacts: CycleArtifacts = {
			cycleId: identity.cycleId,
			triggeredAt: identity.triggeredAt,
			market: market(config, close),
			allocation: {
				decisionId: order.decisionId,
				outcome: "ALLOCATED",
				orders: [order],
				netQuantities: {},
			},
			order,
			risk: risk.value,
			passiveExecution: "NEXT_PRIMARY_CLOSE",
			paperProtection: exiting
				? {
						side: "LONG",
						averagePrice: 100,
						enteredAt: close - duration,
						extremePrice: 100,
						stopLossPrice: 98,
						takeProfitPrice: 102,
					}
				: null,
		};
		const actor = createTradingMachineSession({
			agentId: "passive",
			strategyIds: config.strategyIds,
		});
		actor.send({ type: "START_REQUESTED", permissions });
		actor.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: close });
		actor.send({
			type: "ALARM_FIRED",
			cycleId: identity.cycleId,
			triggeredAt: identity.triggeredAt,
		});
		actor.send({ type: "ACCOUNT_RECONCILED", snapshotId: "account" });
		actor.send({
			type: "MARKET_DATA_READY",
			snapshotId: "m",
			candleClosedAt: close,
			evaluatedAt: close + 1,
		});
		actor.send({ type: "INDICATORS_COMPUTED", indicatorsId: "i" });
		actor.send({ type: "STRATEGIES_EVALUATED", signalsId: "s" });
		actor.send({
			type: "ALLOCATION_COMPLETED",
			decisionId: order.decisionId,
			orderCount: 1,
		});
		actor.send({ type: "RISK_APPROVED" });
		actor.send({
			type: "ORDER_INTENT_PERSISTED",
			clientOrderId: order.clientOrderId,
		});
		actor.send({
			type: "AUTHORIZATION_READY",
			issuedAt: close,
			expiresAt: close + 60_000,
		});
		const runtime = {
			...initialProductRuntime(actor.record, 10_000),
			lastPaperMark: market(config, close).valuationMark!,
			...(exiting && {
				portfolio: { cash: 9_900, positionQuantity: 1, averagePrice: 100 },
				lastTradeAt: close - duration,
			}),
		};
		actor.stop();
		return { config, order, risk: risk.value, identity, artifacts, runtime };
	};
	const btc = product("BTC-USD");
	const eth = product("ETH-USD");
	const products = { "BTC-USD": btc.runtime, "ETH-USD": eth.runtime };
	const slots = parseMultiProductAgentConfiguration({
		...options,
		products: Object.keys(products).map((productId) => ({ productId })),
		portfolioRisk: limits,
	});
	if (!slots.ok) throw Error(slots.error.code);
	const machine = createPortfolioMachineSession({
		products: Object.keys(products),
		limits,
	});
	machine.send({ type: "PORTFOLIO_STARTED" });
	const portfolioSession = {
		configuration: slots.value,
		portfolio: machine.record,
		products,
	};
	machine.stop();
	const agent = Object.assign(Object.create(TradingAgent.prototype), {
		name: "passive",
		sql,
		paperSql: sql,
		ctx: { storage },
		env: {
			INTERNAL_SERVICE_TOKEN: "a".repeat(32),
			MARKET_DATA: {
				fetch: async (request: string, init: RequestInit) => {
					const { productId, timeframe, end, limit } = JSON.parse(
						String(init.body),
					);
					if (request.endsWith("/candles")) {
						const candles = Array.from({ length: limit }, (_, i) => ({
							start: end * 1000 - (limit - i - 1) * duration,
							open: 100,
							high: 101,
							low: 98,
							close: 100,
							volume: 1,
						}));
						return Response.json({
							productId,
							timeframe,
							candles,
							source: "hyperliquid",
							cached: false,
						});
					}
					return Response.json({
						productId,
						price: 100,
						observedAt: Date.now(),
						source: "coinbase",
						cached: false,
					});
				},
			},
		},
		state: {
			...INITIAL_AGENT_STATE,
			enabled: true,
			...(multi
				? { portfolioSession }
				: { ...btc.runtime, configuration: btc.config }),
		} as TradingAgentState,
		setState(next: TradingAgentState) {
			this.state = next;
		},
		ensureIntervalSchedule: async () => ({ time: Date.now() + duration }),
		emitOperatorSideEffects: () => undefined,
	}) as Shell;
	agent.ensureTradingPersistenceSchema();
	const effects = (p = btc) =>
		multi
			? agent.createProductEffects(p.config, p.identity)
			: agent.createEffects(p.config, p.identity);
	const admit = async (p = btc) => {
		const e = effects(p);
		expect(await e.checkpoint(p.artifacts)).toMatchObject({ ok: true });
		expect(
			await e.persistOrderIntent(p.identity.cycleId, p.order),
		).toMatchObject({ ok: true });
		return e.submitOrder(
			p.order,
			p.risk,
			{ issuedAt: close, expiresAt: close + 60_000 },
			100,
			p.runtime.portfolio,
			p.identity.triggeredAt,
			p.artifacts,
		);
	};
	const wake = (low = 98, now = close + duration) => {
		clock.mockReturnValue(now);
		return effects().settlePassiveBeforeDecision!(
			{
				cycleId: "wake",
				triggeredAt: now,
				market: market(btc.config, close + duration, low),
			},
			now,
		);
	};
	const current = () =>
		multi ? agent.state.portfolioSession!.products["BTC-USD"]! : agent.state;
	const waiting = async (lastDecisionCandleClosedAt: number) => {
		const ready = createTradingMachineSession({
			agentId: "passive",
			strategyIds: btc.config.strategyIds,
			lastDecisionCandleClosedAt,
		});
		ready.send({ type: "START_REQUESTED", permissions });
		ready.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: close + duration });
		await effects().persistMachine(ready.record);
		if (multi) await effects(eth).persistMachine(ready.record);
		ready.stop();
	};
	const alarm = async (watermark: number) => {
		await waiting(watermark);
		clock.mockReturnValue(close + duration + 1_000);
		if (multi) await agent.runPortfolio(true, "BTC-USD");
		else await agent.runCurrent(true);
	};
	return {
		sql,
		btc,
		eth,
		agent,
		current,
		effects,
		admit,
		wake,
		alarm,
		waiting,
	};
}

afterEach(() => vi.restoreAllMocks());

describe.each([false, true])("agent NEXT_PRIMARY_CLOSE (multi=%s)", (multi) => {
	it("relit l'admission perdue sans sceller le parent, attend, puis règle une fois à minuit UTC", async () => {
		const { admit, effects, btc, current, sql, wake } = setup(multi);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		expect(await effects().checkpoint(btc.artifacts)).toMatchObject({
			ok: true,
		});
		expect(
			await effects().reconcileOrder(
				btc.order,
				btc.risk,
				btc.runtime.portfolio,
			),
		).toMatchObject({ ok: true, value: { status: "LIMIT_ACCEPTED" } });
		expect(
			await effects().persistCycle(btc.artifacts, {
				value: "persisting",
				context: { ...btc.runtime.machine.context, outcome: "ORDER_PENDING" },
			}),
		).toMatchObject({ ok: true });
		expect(
			await effects().persistCycle(btc.artifacts, {
				value: "persisting",
				context: { ...btc.runtime.machine.context, outcome: "NO_ACTION" },
			}),
		).toMatchObject({ ok: true });
		expect(
			sql`SELECT json_extract(evidence_json, '$.completion') AS terminal FROM dodash_paper_evidence`,
		).toEqual([{ terminal: null }]);
		expect(await wake(98, close + duration - 1)).toMatchObject({
			ok: true,
			value: { kind: "WAIT" },
		});
		expect(sql`SELECT outcome, completed_at FROM dodash_cycles`).toEqual([
			{ outcome: "ORDER_PENDING", completed_at: null },
		]);
		expect(current().portfolio).toEqual(btc.runtime.portfolio);
		expect(await wake()).toMatchObject({
			ok: true,
			value: {
				kind: "READY",
				revision: 1,
				lastTradeAt: close + duration,
				portfolio: { positionQuantity: 1, averagePrice: 99.0099 },
				dailyRiskWindow: { utcDayStart: close + duration },
				paperProtection: { enteredAt: close + duration },
			},
		});
		const applied = current().portfolio;
		expect(await wake()).toMatchObject({
			ok: true,
			value: { revision: 1, portfolio: applied },
		});
		expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([
			{ outcome: "ORDER_CONFIRMED" },
		]);
	});

	it("règle le parent via le vrai réveil avant la déduplication du créneau", async () => {
		const { admit, current, sql, alarm } = setup(multi);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		await alarm(close + duration);
		expect(
			sql`SELECT outcome FROM dodash_cycles ORDER BY triggered_at`,
		).toEqual([{ outcome: "ORDER_CONFIRMED" }, { outcome: "NO_ACTION" }]);
		expect(current()).toMatchObject({
			paperRevision: 1,
			portfolio: { positionQuantity: 1 },
			lastTradeAt: close + duration,
			machine: {
				value: "waiting",
				context: { paperProtection: { enteredAt: close + duration } },
			},
		});
	});

	it("annule au double contact puis règle une seule réduction MARKET et libère le verrou", async () => {
		const { admit, current, sql, alarm } = setup(multi, true);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		await alarm(close);
		expect(
			sql`SELECT outcome FROM dodash_cycles ORDER BY triggered_at`,
		).toEqual([{ outcome: "CANCELLED" }, { outcome: "ORDER_CONFIRMED" }]);
		expect(
			sql`SELECT json_extract(intent_json, '$.type') AS kind FROM dodash_orders WHERE status='CONFIRMED'`,
		).toEqual([{ kind: "MARKET" }]);
		expect(current()).toMatchObject({
			paperRevision: 1,
			portfolio: { positionQuantity: 0 },
		});
		expect(sql`SELECT reduction_json FROM dodash_passive_orders`).toEqual([
			{ reduction_json: null },
		]);
	});

	it.each(["stopAgent", "killAgent"] as const)(
		"%s annule l'engagement sans déclencher de fill",
		async (method) => {
			const { agent, admit, waiting, sql } = setup(multi);
			expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
			await waiting(close);
			expect(await agent[method](permissions)).toMatchObject({ ok: true });
			expect(sql`SELECT status, execution_json FROM dodash_orders`).toEqual([
				{ status: "CANCELLED", execution_json: null },
			]);
		},
	);

	it("restaure la révision absolue après interruption entre commit SQL et état SDK", async () => {
		const { agent, admit, wake, current, sql } = setup(multi);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		vi.spyOn(agent, "setState").mockImplementationOnce(() => {
			throw Error("interrupted");
		});
		expect(await wake()).toMatchObject({
			ok: false,
			error: { code: "PERSISTENCE_FAILURE" },
		});
		expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([
			{ outcome: "ORDER_CONFIRMED" },
		]);
		expect(current().portfolio.positionQuantity).toBe(0);
		await agent.onStart();
		expect(current()).toMatchObject({
			paperRevision: 1,
			portfolio: { positionQuantity: 1 },
			lastTradeAt: close + duration,
		});
		expect(sql`SELECT book_json FROM dodash_passive_books`).toEqual([
			{ book_json: null },
		]);
	});

	it("interdit le reset et le contrôle sans permission, puis annule sans débit", async () => {
		const { agent, admit, effects, current, btc, sql } = setup(multi);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		expect(await agent.resetAgent(permissions)).toMatchObject({
			ok: false,
			error: { code: "INVALID_STATE" },
		});
		expect(
			await agent.killAgent({ ...permissions, canControl: false }),
		).toMatchObject({ ok: false });
		expect(sql`SELECT status FROM dodash_orders`).toEqual([
			{ status: "PENDING" },
		]);
		expect(
			await effects().cancelCurrentEffect("permission-revoked"),
		).toMatchObject({ ok: true });
		expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([
			{ outcome: "CANCELLED" },
		]);
		expect(current().portfolio).toEqual(btc.runtime.portfolio);
	});
});

it("remplace la contribution du candidat et relit la réservation concurrente avant admission", async () => {
	const { effects, admit, eth } = setup(true);
	const propose = effects(eth).proposePortfolioRisk!;
	expect(await propose("ETH-USD", 100)).toMatchObject({ approved: true });
	expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
	expect(await propose("ETH-USD", 50)).toMatchObject({ approved: true });
	expect(await propose("ETH-USD", 51)).toMatchObject({ approved: false });
	expect(await admit(eth)).toMatchObject({
		status: "REJECTED",
		error: { detail: "INVALID_RESERVATION" },
	});
});

it.each(["NEXT_PRIMARY_CLOSE", "IMMEDIATE"])(
	"refuse le /start mono %s sur un livre différé non plat",
	async (passiveExecution) => {
		const { agent, admit, wake, waiting } = setup(false);
		expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
		expect(await wake()).toMatchObject({ ok: true });
		await waiting(close);
		expect(await agent.stopAgent(permissions)).toMatchObject({ ok: true });
		expect(
			await agent.startAgent(
				{ ...options, productId: "BTC-USD", passiveExecution },
				permissions,
			),
		).toMatchObject({ ok: false, error: { code: "INVALID_STATE" } });
		expect(agent.state.portfolio.positionQuantity).toBe(1);
	},
);

it("ne remplace pas une révision plus récente par une confirmation non acquittée", async () => {
	const { agent, admit, wake, current, sql } = setup(false);
	expect(await admit()).toEqual({ status: "LIMIT_ACCEPTED" });
	vi.spyOn(agent, "setState").mockImplementationOnce(() => {
		throw Error("interrupted");
	});
	expect(await wake()).toMatchObject({ ok: false });
	const portfolio = { cash: 10_100, positionQuantity: 0, averagePrice: 0 };
	agent.state = {
		...agent.state,
		portfolio,
		paperRevision: 2,
		lastTradeAt: close + 2 * duration,
	};
	await agent.onStart();
	expect(current()).toMatchObject({
		portfolio,
		paperRevision: 2,
		lastTradeAt: close + 2 * duration,
	});
	expect(sql`SELECT book_json FROM dodash_passive_books`).toEqual([
		{ book_json: null },
	]);
});
