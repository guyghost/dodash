import type { OrderIntent, ProductId } from "@dodash/domain";
import { executePaperOrder } from "@dodash/paper-execution";
import { checkRisk } from "@dodash/risk";
import { describe, expect, it, vi } from "vitest";
import {
	type AgentConfiguration,
	parseAgentConfiguration,
	parseMultiProductAgentConfiguration,
} from "../src/configuration.js";
import { createTradingMachineSession } from "../src/machine-session.js";
import { createPortfolioMachineSession, initialProductRuntime } from "../src/portfolio-runtime.js";
import { INITIAL_AGENT_STATE, type TradingAgentState } from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import type { CycleArtifacts } from "../src/types.js";
import { executionWorkflowError, storageWorkflowError } from "../src/workflow-errors.js";
import { createSqliteStorage } from "./sqlite-storage.js";

vi.mock("agents", () => ({ Agent: class {} }));

const triggeredAt = 1_800_000_000_000;
const previousTradeAt = triggeredAt - 3_600_000;
const cycleId = "cycle-1";
const agentId = "paper-recovery";
const before = { cash: 10_000, positionQuantity: 0, averagePrice: 0 };

interface RecoveryOptions {
	readonly retry?: boolean;
	readonly path?: "direct" | "reconciled" | "pending" | "authorizing";
	readonly applied?: boolean;
	readonly interruptAfterCommit?: boolean;
	readonly newOrder?: boolean;
	readonly reject?: "quote unavailable" | "no fill";
	readonly fault?: "unreadable" | "wrong cycle" | "wrong date" | "wrong price" | "wrong fee" | "write failure" | "fill evidence failure" | "ignored write" | "stale checkpoint" | "wrong order";
}

const checkpoint = (order: OrderIntent, exchangeOrderId: string, { retry, path = "direct" }: RecoveryOptions) => {
	const actor = createTradingMachineSession({ agentId, strategyIds: order.strategyIds });
	actor.send({ type: "START_REQUESTED", permissions: { canControl: true, canTrade: true } });
	actor.send({ type: "SCHEDULE_SUCCEEDED", nextWakeAt: triggeredAt });
	const eth = initialProductRuntime(actor.record, 12_345);
	actor.send({ type: "ALARM_FIRED", cycleId, triggeredAt });
	actor.send({ type: "ACCOUNT_RECONCILED", snapshotId: "account" });
	actor.send({
		type: "MARKET_DATA_READY",
		snapshotId: "market",
		candleClosedAt: triggeredAt,
		evaluatedAt: triggeredAt,
	});
	actor.send({ type: "INDICATORS_COMPUTED", indicatorsId: "indicators" });
	actor.send({ type: "STRATEGIES_EVALUATED", signalsId: "signals" });
	actor.send({ type: "ALLOCATION_COMPLETED", decisionId: order.decisionId, orderCount: 1 });
	actor.send({ type: "RISK_APPROVED" });
	actor.send({ type: "ORDER_INTENT_PERSISTED", clientOrderId: order.clientOrderId });
	if (path !== "authorizing")
		actor.send({ type: "AUTHORIZATION_READY", issuedAt: triggeredAt, expiresAt: triggeredAt + 60_000 });
	if (path === "pending" || path === "reconciled") {
		actor.send({ type: "ORDER_OUTCOME_UNKNOWN", error: executionWorkflowError("ORDER_OUTCOME_UNKNOWN", true) });
		if (path === "reconciled") actor.send({ type: "ORDER_RECONCILED", exchangeOrderId });
	} else if (path === "direct") {
		actor.send({ type: "ORDER_CONFIRMED", exchangeOrderId });
	}
	if (retry) actor.send({ type: "PERSIST_FAILED", error: storageWorkflowError() });
	const machine = actor.record;
	actor.stop();
	if (path === "authorizing" || path === "pending") {
		expect(machine.value).toBe(path === "authorizing" ? "authorizing" : "reconcilingOrder");
	} else {
		expect(machine.value).toBe(retry ? "retryingPersistence" : "persisting");
		expect(machine.context.outcome).toBe("ORDER_CONFIRMED");
	}
	return { machine, eth };
};

const fillFixture = (configuration: AgentConfiguration, { path, fault }: RecoveryOptions) => {
	const { productId, strategyIds, broker } = configuration;
	const order: OrderIntent = {
		clientOrderId: "paper-recovery-order",
		decisionId: "decision-1",
		productId,
		strategyIds,
		side: "BUY",
		type: "MARKET",
		quantity: 0.01,
		limitPrice: null,
	};
	const price = 50_000;
	const risk = checkRisk(
		order,
		{
			marketPrice: price,
			currentPositionQuantity: 0,
			otherExposureNotional: 0,
			dailyPnl: 0,
			lastTradeAt: previousTradeAt,
			now: triggeredAt,
			killSwitchActive: false,
		},
		configuration.risk,
	);
	if (!risk.ok || risk.value.status !== "APPROVED") throw new Error("risk fixture was rejected");
	const executedAt = fault === "wrong date" ? triggeredAt - 60_000 : triggeredAt;
	const execution = executePaperOrder(before, order, price, executedAt, broker);
	if (!execution.ok) throw new Error(execution.error.code);
	const {
		portfolio,
		trade: { fill },
	} = execution.value;
	const { exchangeOrderId } = fill;
	const checkpointFill = {
		...fill,
		price: fault === "wrong price" ? fill.price + 1 : fill.price,
		fee: fault === "wrong fee" ? fill.fee + 0.1 : fill.fee,
	};
	const artifacts: CycleArtifacts = {
		cycleId,
		triggeredAt: fault === "stale checkpoint" ? triggeredAt - 60_000 : triggeredAt,
		order,
		risk: risk.value,
		market: {
			productId,
			timeframe: configuration.timeframe,
			source: "coinbase",
			cached: false,
			candles: [{ start: triggeredAt - 60_000, open: price, high: price, low: price, close: price, volume: 1 }],
		},
		...(path === "pending" || path === "authorizing"
			? {}
			: { execution: { exchangeOrderId, fill: checkpointFill } }),
	};
	return { order, fill, exchangeOrderId, portfolio, artifacts };
};

const resume = async (multi: boolean, scenario: RecoveryOptions) => {
	const { path = "direct", applied, fault, reject } = scenario;
	const options = {
		strategyIds: ["breakout"],
		timeframe: "ONE_MINUTE",
		strategyOptions: { positionAware: path === "pending" || path === "authorizing" },
	};
	const parsed = parseAgentConfiguration({ productId: "BTC-USD", ...options });
	const limits = { maxGrossExposure: 20_000, maxDailyLoss: 2_000 };
	const slots = parseMultiProductAgentConfiguration({
		products: [{ productId: "BTC-USD" }, { productId: "ETH-USD" }],
		...options,
		portfolioRisk: limits,
	});
	if (!parsed.ok || !slots.ok) throw new Error("invalid configuration");
	const { productId } = parsed.value;
	const { order, fill, exchangeOrderId, portfolio, artifacts } = fillFixture(parsed.value, scenario);
	const { machine, eth } = checkpoint(
		fault === "wrong order" ? { ...order, clientOrderId: "other-order" } : order,
		exchangeOrderId,
		scenario,
	);

	const { db, sql, storage } = createSqliteStorage();
	const slot = multi ? productId : null;
	const journalCycle = fault === "wrong cycle" ? "cycle-2" : cycleId;
	const intentOnly = scenario.newOrder || reject !== undefined;
	const stored =
		intentOnly ? null : fault === "unreadable" ? "{" : JSON.stringify({ status: "CONFIRMED", exchangeOrderId, fill, portfolio });
	const orchestrator = createPortfolioMachineSession({ products: ["BTC-USD", "ETH-USD"], limits });
	orchestrator.send({ type: "PORTFOLIO_STARTED" });
	const btc = {
		...initialProductRuntime(machine, before.cash),
		portfolio: applied ? portfolio : before,
		lastTradeAt: applied ? triggeredAt : previousTradeAt,
	};
	const portfolioSession = {
		configuration: slots.value,
		portfolio: orchestrator.record,
		products: { [productId]: btc, "ETH-USD": eth },
	};
	orchestrator.stop();

	const runtime = (state: TradingAgentState) => (multi ? state.portfolioSession?.products[productId] : state);
	let interrupt = scenario.interruptAfterCommit;
	const writes: TradingAgentState[] = [];
	const schedule = vi.fn(async () => ({ time: triggeredAt + 60_000 }));
	const agent = Object.assign(Object.create(TradingAgent.prototype), {
		name: agentId,
		env: {
			INTERNAL_SERVICE_TOKEN: "x".repeat(32),
			MARKET_DATA: {
				fetch: async () => reject === "quote unavailable"
					? new Response(null, { status: 503 })
					: Response.json({ productId, price: 50_000, observedAt: triggeredAt, source: "coinbase", cached: false }),
			},
		},
		sql,
		paperSql: sql,
		ctx: { storage },
		state: {
			...INITIAL_AGENT_STATE,
			enabled: true,
			...(multi ? { portfolioSession } : { ...btc, configuration: parsed.value }),
		} as TradingAgentState,
		setState(next: TradingAgentState) {
			if (interrupt && runtime(next)?.machine?.value === "scheduling") {
				interrupt = false;
				throw new Error("state write interrupted");
			}
			this.state = next;
			writes.push(next);
		},
		ensureIntervalSchedule: schedule,
		emitOperatorSideEffects: () => undefined,
	}) as {
		state: TradingAgentState;
		ensureTradingPersistenceSchema(): void;
		checkpoint(artifacts: CycleArtifacts, productId?: ProductId): Promise<unknown>;
		reconcilePaperOrder(): Promise<unknown>;
		submitPaperOrder(): Promise<unknown>;
		runPortfolio(alarm: boolean, id: ProductId): Promise<void>;
		runCurrent(alarm: boolean): Promise<void>;
	};
	const reconcile = vi.spyOn(agent, "reconcilePaperOrder");
	const submit = vi.spyOn(agent, "submitPaperOrder");
	agent.ensureTradingPersistenceSchema();
	sql`INSERT INTO dodash_orders (
		client_order_id, cycle_id, intent_json, status, exchange_order_id, execution_json, product_id, created_at, updated_at
	) VALUES (
		${order.clientOrderId}, ${journalCycle}, ${JSON.stringify(order)}, ${intentOnly ? "INTENT_PERSISTED" : "CONFIRMED"},
		${intentOnly ? null : exchangeOrderId}, ${stored}, ${slot}, ${triggeredAt}, ${triggeredAt}
	)`;
	if (scenario.newOrder) {
		expect(await agent.checkpoint(artifacts, slot ?? undefined)).toMatchObject({ ok: true });
		if (fault === "fill evidence failure") db.exec(`CREATE TRIGGER fail_fill AFTER UPDATE ON dodash_paper_evidence
			WHEN json_extract(NEW.evidence_json, '$.fill') IS NOT NULL
			BEGIN SELECT RAISE(FAIL, 'fill evidence unavailable'); END;`);
	} else {
		sql`INSERT INTO dodash_cycles (cycle_id, triggered_at, phase, outcome, artifacts_json, product_id, updated_at)
			VALUES (${cycleId}, ${triggeredAt}, ${path === "authorizing" ? "checkingRisk" : path === "direct" ? "submittingOrder" : "reconcilingOrder"},
					'RUNNING', ${JSON.stringify(artifacts)}, ${slot}, ${triggeredAt})`;
	}
	if (fault === "write failure" || fault === "ignored write") {
		const failure = fault === "write failure" ? "FAIL, 'persistence failed'" : "IGNORE";
		db.exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON dodash_cycles
			WHEN NEW.outcome IN ('ORDER_CONFIRMED', 'ORDER_REJECTED') BEGIN SELECT RAISE(${failure}); END;`);
	}
	const run = () => multi ? agent.runPortfolio(false, productId) : agent.runCurrent(false);
	if (interrupt) {
		await expect(run()).rejects.toThrow("state write interrupted");
		expect(runtime(agent.state)).toMatchObject({
			machine: { value: "persisting" }, portfolio: before, lastTradeAt: previousTradeAt,
		});
		expect(schedule).not.toHaveBeenCalled();
		expect(sql`SELECT outcome FROM dodash_cycles WHERE completed_at IS NOT NULL`).toEqual([
			{ outcome: reject ? "ORDER_REJECTED" : "ORDER_CONFIRMED" },
		]);
		// On restart the cycle is already durable. Any rewrite is a regression.
		db.exec(`CREATE TRIGGER immutable_cycle BEFORE UPDATE ON dodash_cycles
			BEGIN SELECT RAISE(FAIL, 'cycle already completed'); END;`);
	}
	await run();

	expect(submit).toHaveBeenCalledTimes(path === "authorizing" && !reject ? 1 : 0);
	if (fault === "stale checkpoint" || fault === "wrong order") expect(reconcile).not.toHaveBeenCalled();
	else if (path === "pending") expect(reconcile).toHaveBeenCalled();
	else if (path !== "authorizing") expect(reconcile).not.toHaveBeenCalled();
	if (!fault) expect(sql`SELECT outcome FROM dodash_cycles`).toEqual([{ outcome: reject ? "ORDER_REJECTED" : "ORDER_CONFIRMED" }]);
	if (fault === "fill evidence failure") {
		expect(reconcile).toHaveBeenCalledTimes(1);
		expect(sql`SELECT json_extract(evidence_json, '$.fill') AS fill FROM dodash_paper_evidence`)
			.toEqual([{ fill: null }]);
	} else if (scenario.newOrder) {
		expect(sql`SELECT json_extract(evidence_json, '$.state') AS state,
			json_extract(evidence_json, '$.fill.fillId') AS id FROM dodash_paper_evidence`)
			.toEqual([{ state: "sealed", id: fill.fillId }]);
		expect(sql`SELECT status, exchange_order_id, json_extract(execution_json, '$.fill.fillId') AS id FROM dodash_orders`)
			.toEqual([{ status: "CONFIRMED", exchange_order_id: exchangeOrderId, id: fill.fillId }]);
	} else {
		expect(sql`SELECT execution_json FROM dodash_orders`).toEqual([{ execution_json: stored }]);
	}
	if (multi) expect(agent.state.portfolioSession?.products["ETH-USD"]).toBe(eth);
	const [journal] = sql`SELECT status, exchange_order_id, execution_json FROM dodash_orders`;
	const [cycle] = sql`SELECT outcome, completed_at, json_extract(error_json, '$.detail') AS detail FROM dodash_cycles`;
	const runtimes = writes.map(runtime);
	const [storedCycle] = sql`SELECT
		json_extract(artifacts_json, '$.paperProtection') AS protection,
		json_extract(artifacts_json, '$.execution') AS execution FROM dodash_cycles`;
	const scheduling = runtimes.find((s) => s?.machine?.value === "scheduling");
	return { scheduling, schedule, final: runtime(agent.state), portfolio, runtimes, storedCycle, journal, cycle };
};

describe.each([false, true])("paper recovery from the SQLite journal (multi=%s)", (multi) => {
	it.each([
		{ path: "direct", retry: false, applied: false },
		{ path: "direct", retry: false, applied: true },
		{ path: "reconciled", retry: false, applied: false },
		{ path: "reconciled", retry: true, applied: false },
	] as const)(
		"restores the absolute book before scheduling (path=$path, retry=$retry, applied=$applied)",
		async (scenario) => {
			const { scheduling, schedule, final, portfolio } = await resume(multi, scenario);
			expect(scheduling).toMatchObject({ portfolio, lastTradeAt: triggeredAt });
			expect(schedule).toHaveBeenCalledTimes(1);
			expect(final).toMatchObject({
				portfolio,
				lastTradeAt: triggeredAt,
				machine: { value: "waiting", context: { outcome: "ORDER_CONFIRMED" } },
			});
		},
	);

	it.each([
		{ path: "pending", newOrder: false },
		{ path: "authorizing", newOrder: true },
	] as const)("recovers a committed fill from $path after the scheduling state write crashes without rewriting the cycle", async (scenario) => {
		const { final, portfolio, schedule } = await resume(multi, { ...scenario, interruptAfterCommit: true });
		expect(final).toMatchObject({
			portfolio, lastTradeAt: triggeredAt,
			machine: { value: "waiting", context: { outcome: "ORDER_CONFIRMED", paperProtection: { side: "LONG" } } },
		});
		expect(schedule).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ path: "authorizing", reject: "quote unavailable", interruptAfterCommit: false },
		{ path: "authorizing", reject: "quote unavailable", interruptAfterCommit: true },
		{ path: "pending", reject: "no fill", interruptAfterCommit: false },
	] as const)("closes the rejected intent and cycle together ($reject, interrupted=$interruptAfterCommit)", async (scenario) => {
		const { final, journal, cycle, schedule } = await resume(multi, scenario);
		expect(journal).toEqual({ status: "REJECTED", exchange_order_id: null, execution_json: null });
		expect(cycle).toEqual({
			outcome: "ORDER_REJECTED", completed_at: expect.any(Number),
			detail: scenario.reject === "quote unavailable" ? "EXECUTION_QUOTE_UNAVAILABLE" : null,
		});
		expect(final).toMatchObject({
			portfolio: before, lastTradeAt: previousTradeAt,
			machine: { value: "waiting", context: { outcome: "ORDER_REJECTED", paperProtection: null } },
		});
		expect(schedule).toHaveBeenCalledTimes(1);
	});

	it.each(["write failure", "ignored write"] as const)("rolls back the order if its cycle cannot close (%s)", async (fault) => {
		const { final, journal, cycle, schedule } = await resume(multi, {
			path: "authorizing", reject: "quote unavailable", fault,
		});
		expect(schedule).not.toHaveBeenCalled();
		expect(cycle).toMatchObject({ outcome: "RUNNING", completed_at: null });
		expect(journal).toEqual({ status: "INTENT_PERSISTED", exchange_order_id: null, execution_json: null });
		expect(final).toMatchObject({ portfolio: before, lastTradeAt: previousTradeAt, machine: { value: "failed" } });
	});

	it("rolls back a failed fill proof and reconciles without broker rejection or resubmission", async () => {
		const { final, journal, cycle, runtimes, schedule } = await resume(multi, {
			path: "authorizing", newOrder: true, fault: "fill evidence failure",
		});
		expect(schedule).not.toHaveBeenCalled();
		expect(journal).toEqual({ status: "INTENT_PERSISTED", exchange_order_id: null, execution_json: null });
		expect(cycle).toMatchObject({ outcome: "RUNNING", completed_at: null });
		const reconciling = runtimes.find((r) => r?.machine?.value === "reconcilingOrder");
		expect(reconciling?.machine?.context.lastError).toEqual(storageWorkflowError());
		expect(final).toMatchObject({
			portfolio: before, lastTradeAt: previousTradeAt,
			machine: { value: "failed", context: { outcome: "FAILED", lastError: storageWorkflowError(false) } },
		});
	});

	it("reconciles the matching SQLite fill and restores its protection", async () => {
		const { final, portfolio, schedule, storedCycle } = await resume(multi, { path: "pending" });
		expect(storedCycle).toEqual({ protection: expect.any(String), execution: expect.any(String) });
		expect(final).toMatchObject({
			portfolio,
			lastTradeAt: triggeredAt,
			machine: {
				value: "waiting",
				context: {
					outcome: "ORDER_CONFIRMED",
					paperProtection: { side: "LONG", averagePrice: portfolio.averagePrice, enteredAt: triggeredAt },
				},
			},
		});
		expect(schedule).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ path: "pending", fault: "stale checkpoint" },
		{ path: "pending", fault: "wrong order" },
		{ path: "pending", fault: "wrong cycle" },
		{ path: "pending", fault: "wrong date" },
		{ path: "authorizing", fault: "wrong date" },
	] as const)("never protects a foreign fill on restart from $path ($fault)", async (scenario) => {
		const { final, schedule, runtimes, storedCycle } = await resume(multi, scenario);
		expect(storedCycle).toEqual({ protection: null, execution: null });
		for (const saved of runtimes) {
			expect(saved).toMatchObject({
				portfolio: before,
				lastTradeAt: previousTradeAt,
				machine: { context: { paperProtection: null } },
			});
		}
		expect(schedule).not.toHaveBeenCalled();
		expect(final?.machine?.value).toBe("failed");
	});

	it.each(["write failure", "ignored write"] as const)("keeps the previous book and cooldown on persistence failure (%s)", async (fault) => {
		const { final, schedule, runtimes } = await resume(multi, { path: "pending", fault });
		expect(runtimes.some((state) => state?.machine?.value === "retryingPersistence")).toBe(true);
		expect(schedule).not.toHaveBeenCalled();
		expect(final).toMatchObject({
			portfolio: before,
			lastTradeAt: previousTradeAt,
			machine: { value: "failed", context: { lastError: { code: "PERSISTENCE_FAILURE" } } },
		});
	});

	it.each(["unreadable", "wrong cycle", "wrong price", "wrong fee"] as const)(
		"fails closed without scheduling (%s)",
		async (fault) => {
			const { scheduling, schedule, final } = await resume(multi, { fault });
			expect(scheduling).toBeUndefined();
			expect(schedule).not.toHaveBeenCalled();
			expect(final).toMatchObject({
				portfolio: before,
				lastTradeAt: previousTradeAt,
				machine: { value: "failed", context: { lastError: { code: "PERSISTENCE_FAILURE" } } },
			});
		},
	);
});
