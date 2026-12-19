import { DatabaseSync, type StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
	ok,
	type ProductId,
	validateMarketDataIntegrity,
} from "@dodash/domain";
import type {
	IndicatorConfig,
	IndicatorSnapshot,
} from "@dodash/indicators-prolog";

// Cache Prolog borné à la fenêtre identifiée par référence, jamais aux décisions.
const windows = vi.hoisted(
	() =>
		new WeakMap<
			object,
			{ snapshot: IndicatorSnapshot; config: IndicatorConfig }
		>(),
);
vi.mock("@dodash/indicators-prolog", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@dodash/indicators-prolog")>();
	const computeIndicators: typeof actual.computeIndicators = async (
		candles,
		config,
		book,
		funding,
	) => {
		const entry = windows.get(candles);
		if (!entry) return actual.computeIndicators(candles, config, book, funding);
		if (
			book ||
			funding ||
			config !== entry.config ||
			candles.at(-1)?.start !== entry.snapshot.candleClosedAt
		)
			throw Error("INPUT");
		return ok(entry.snapshot);
	};
	return { ...actual, computeIndicators };
});

import {
	type ParityRow,
	type ParitySettlement,
	resolvePaperBreakEven,
	selectPaperLeaderIndicators,
} from "@dodash/models";
import { vi } from "vitest";
import type { ParityRun } from "../../../packages/backtest/scripts/parity-input.js";
import {
	type AgentConfiguration,
	parseAgentConfiguration,
	parseMultiProductAgentConfiguration,
} from "../src/configuration.js";
import { runTradingCycle } from "../src/interpreter.js";
import {
	createTradingMachineSession,
	type PersistedTradingMachine,
} from "../src/machine-session.js";
import { PaperEvidenceStore } from "../src/paper-cycle-evidence.js";
import type { SqlExecutor } from "../src/paper-order-store.js";
import { PassiveStore } from "../src/passive-store.js";
import {
	createPortfolioMachineSession,
	initialProductRuntime,
	type PortfolioProductRuntime,
} from "../src/portfolio-runtime.js";
import {
	type CycleInvocationIdentity,
	INITIAL_AGENT_STATE,
	paperValuationFor,
	resolveCycleDailyRiskCompletion,
	resolveCycleDailyRiskStart,
	type TradingAgentState,
} from "../src/state.js";
import { TradingAgent } from "../src/trading-agent.js";
import type {
	CycleArtifacts,
	OrderSubmission,
	TradingCycleEffects,
} from "../src/types.js";

// Même couture locale que passive-agent.test.ts : seul le SDK Durable Object est absent.
type Shell = {
	state: TradingAgentState;
	ensureTradingPersistenceSchema(): void;
	createEffects(
		c: AgentConfiguration,
		id: CycleInvocationIdentity,
	): TradingCycleEffects;
	createProductEffects(
		c: AgentConfiguration,
		id: CycleInvocationIdentity,
	): TradingCycleEffects;
	reportProductExposureFromState(id: ProductId): void;
	toCycleSummary(
		a: CycleArtifacts,
		m: PersistedTradingMachine,
	): PortfolioProductRuntime["lastCycle"];
	loadArtifacts(id: string, slot?: ProductId): CycleArtifacts | null;
};
const name = "parity";
function localShell(db: DatabaseSync, state: TradingAgentState) {
	const statements = new Map<TemplateStringsArray, StatementSync>();
	const sql: SqlExecutor = <T>(
		parts: TemplateStringsArray,
		...values: (number | string | boolean | null)[]
	) => {
		let statement = statements.get(parts);
		if (!statement) {
			statement = db.prepare(parts.join("?"));
			statements.set(parts, statement);
		}
		return statement.all(
			...values.map((v) => (typeof v === "boolean" ? Number(v) : v)),
		) as T[];
	};
	function transactionSync<T>(fn: () => T) {
		db.exec("BEGIN");
		try {
			const value = fn();
			db.exec("COMMIT");
			return value;
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	}
	const storage = {
		transactionSync,
		sql: {
			exec: (query: string) => {
				const rows = db.prepare(query).all();
				return { toArray: () => rows };
			},
		},
	};
	const agent: Shell = Object.assign(Object.create(TradingAgent.prototype), {
		name,
		sql,
		paperSql: sql,
		state,
		ctx: { storage },
		env: {
			// La garde de divergence reste active, sans source exogène : la
			// cotation locale ne dispose que de la dernière clôture admise.
			INTERNAL_SERVICE_TOKEN: "x".repeat(32),
			MARKET_DATA: {
				fetch: async (_url: string, init: RequestInit) => {
					const { productId } = JSON.parse(String(init.body));
					const mark = runtime(agent, productId).lastPaperMark;
					if (!mark || mark.candleClosedAt !== Date.now() - 1)
						throw Error("INPUT");
					return Response.json({
						productId,
						price: mark.price,
						observedAt: Date.now(),
						source: "coinbase",
						cached: false,
					});
				},
			},
		},
		setState(next: TradingAgentState) {
			this.state = next;
		},
	});
	const store = new PassiveStore(
		sql,
		new PaperEvidenceStore(sql, name),
		transactionSync,
	);
	Object.defineProperty(agent, "passiveStore", { value: store }); // pas de télémétrie locale
	const boot = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		agent.ensureTradingPersistenceSchema();
	} finally {
		boot.mockRestore();
	}
	return { agent, store, sql };
}

function options(input: ParityRun) {
	return {
		timeframe: "FIVE_MINUTE",
		intervalSeconds: input.intervalMs / 1000,
		// La marque de l'autre poche a exactement un créneau + le retard nominal.
		maxMarketStalenessMs: input.intervalMs + 1,
		initialCapital: input.initialCapital,
		indicators: input.indicators,
		broker: input.broker,
		maxDecisionNotional: input.maxDecisionNotional,
		minNetQuantity: input.minNetQuantity,
		executionStyle: input.policy.executionStyle,
		passiveExecution: input.policy.passiveExecution,
		candleLimit: input.policy.candleLimit,
		strategyIds: input.strategies.ids,
		strategyOptions: {
			positionAware: true,
			maxTrendStrength: 40,
			minRelativeVolume: 0.9,
		},
		sizingPolicy: {
			type: "TARGET_SIGNAL_NOTIONAL",
			targetSignalNotional: 4000,
			confidenceCalibration: "POWER_QUARTER",
		},
	};
}
function pocket(input: ParityRun, product: string) {
	const parsed = parseAgentConfiguration({
		...options(input),
		productId: product,
		risk: input.risk,
	});
	if (!parsed.ok) throw Error(parsed.error.code);
	const config = parsed.value;
	const series = input.candles[product]!;
	const snapshots = input.snapshots[product]!;
	const previous = snapshots[input.warmup - 1];
	if (
		!previous ||
		previous.candleClosedAt !== series[input.warmup - 1]?.start ||
		!isDeepStrictEqual(config.indicators, input.indicators) ||
		config.candleLimit !== input.warmup
	)
		throw Error("INVALID_INDICATORS");
	const actor = createTradingMachineSession({
		agentId: name,
		strategyIds: config.strategyIds,
		maxMarketStalenessMs: config.maxMarketStalenessMs,
	});
	actor.send({
		type: "START_REQUESTED",
		permissions: { canTrade: true, canControl: true },
	});
	actor.send({
		type: "SCHEDULE_SUCCEEDED",
		nextWakeAt: series[input.warmup]!.start + input.intervalMs + 1,
	});
	const runtime = {
		...initialProductRuntime(actor.record, input.initialCapital),
		previousIndicators: previous,
	};
	actor.stop();
	return {
		config,
		series,
		runtime,
		realized: 0,
		pending: null as ParityRow["order"],
		parentClose: 0,
	};
}
type Pocket = Awaited<ReturnType<typeof pocket>>;
type Local = ReturnType<typeof localShell>;
type Recovery = { admissions: number; commits: number };
const crash = Symbol("crash");

async function cycle(
	input: ParityRun,
	p: Pocket,
	index: number,
	local: Local,
	recovery?: Recovery,
): Promise<ParityRow> {
	const { agent, sql, store } = local;
	const { config, series } = p;
	const { productId } = config;
	const slot = agent.state.portfolioSession ? productId : undefined;
	const candle = series[index]!;
	const closeAt = candle.start + input.intervalMs;
	const mark = candle.close;
	const triggeredAt = Date.now();
	const cycleId = `${productId}:${closeAt}`;
	const identity = { cycleId, triggeredAt, loadCycleId: null };
	const candles = series.slice(index + 1 - config.candleLimit, index + 1);
	const snapshot = input.snapshots[productId]?.[index];
	if (
		triggeredAt !== closeAt + 1 ||
		!snapshot ||
		snapshot.candleClosedAt !== candle.start ||
		candles.length !== config.candleLimit ||
		candles[0]?.start !== closeAt - config.candleLimit * input.intervalMs
	)
		throw Error("INPUT");
	windows.set(candles, { snapshot, config: config.indicators });
	const leaderIndicators =
		productId === "BTC-USD"
			? null
			: slot
				? selectPaperLeaderIndicators(
						agent.state.portfolioSession?.products["BTC-USD"],
						input.intervalMs,
					)
				: (input.leaderIndicatorsByStart[candle.start] ?? null);
	const settlements: ParitySettlement[] = [];
	let refusal: string | null = null;
	const execute = async (resume: boolean) => {
		const before = runtime(agent, productId);
		const base = slot
			? agent.createProductEffects(config, identity)
			: agent.createEffects(config, identity);
		const propose = base.proposePortfolioRisk;
		const effects: TradingCycleEffects = {
			...base,
			ensureSchedule: async () =>
				ok({ nextWakeAt: triggeredAt + input.intervalMs }),
			fetchMarketData: async () =>
				ok({
					productId,
					source: "hyperliquid",
					cached: false,
					timeframe: config.timeframe,
					candles,
					valuationMark: {
						source: "HYPERLIQUID_CANDLE_CLOSE",
						price: mark,
						candleClosedAt: closeAt,
						timeframe: config.timeframe,
						maxMarketStalenessMs: config.maxMarketStalenessMs,
					},
				}),
			fetchOrderBook: async () => null,
			// L'interpréteur conserve les checkpoints intermédiaires en mémoire. Les
			// cycles avec intention passent par les vrais commits et preuves SQLite.
			checkpoint: async (a) => (a.order ? base.checkpoint(a) : ok(undefined)),
			persistCycle: async (a, m) =>
				a?.order ? base.persistCycle(a, m) : ok(undefined),
			settlePassiveBeforeDecision: async (a, at) => {
				if (recovery && p.pending && !resume) {
					// Coupure après le commit SQLite, avant la publication de l'état SDK.
					const result = store.settle(a, config, before.portfolio, at);
					if (!result.ok) throw Error(result.error.code);
					if (store.latestBook(productId)) {
						recovery.commits++;
						throw crash;
					}
				}
				const result = await base.settlePassiveBeforeDecision!(a, at);
				if (p.pending && result.ok && result.value.kind === "READY") {
					settlements.push(
						receipt(
							sql,
							p,
							p.pending,
							p.parentClose,
							p.pending.limitPrice!,
							result.value.paperProtection,
						),
					);
					p.pending = null;
				}
				return result;
			},
			...(propose && {
				proposePortfolioRisk: async (...args: Parameters<typeof propose>) => {
					const decision = await propose(...args);
					if (!decision.approved) refusal = decision.reasonCode;
					return decision;
				},
			}),
			submitOrder: async (...args) => {
				const result = await base.submitOrder(...args);
				if (result.status === "REJECTED")
					refusal = result.error.detail ?? result.error.code;
				if (recovery && result.status === "LIMIT_ACCEPTED" && !resume) {
					recovery.admissions++;
					throw crash;
				}
				return result;
			},
		};
		return runTradingCycle({
			...before,
			agentId: name,
			configuration: config,
			cycleId,
			triggeredAt,
			triggerAlarm: !resume,
			leaderIndicators,
			...(input.breakoutDiagnostic
				? { breakoutDiagnostic: input.breakoutDiagnostic }
				: {}),
			effects,
			artifacts: resume ? agent.loadArtifacts(cycleId, slot) : null,
		});
	};
	const result = await execute(false).catch((error) => {
		if (error !== crash) throw error;
		agent.state = structuredClone(agent.state);
		return execute(true);
	});
	const { artifacts: a } = result;
	let machine = result.machine;
	const { outcome } = machine.context;
	if (
		!a ||
		machine.value !== "waiting" ||
		![
			"NO_ACTION",
			"ORDER_CONFIRMED",
			"ORDER_PENDING",
			"RISK_REJECTED",
			"ORDER_REJECTED",
		].includes(outcome)
	)
		throw Error(
			`${cycleId}:${machine.value}:${outcome}:${machine.context.lastError?.code}`,
		);
	const settled = runtime(agent, productId);
	const { portfolio, lastTradeAt, lastPaperMark } = settled;
	const { cash, positionQuantity, averagePrice } = portfolio;
	// Keep the prior stop for the completed cycle and any already admitted LIMIT.
	const experiment = input.breakEvenDiagnostic;
	if (experiment) {
		const protection = machine.context.paperProtection ?? null;
		const next = resolvePaperBreakEven({
			mode: experiment.mode,
			protection,
			close: mark,
			closeAt,
			intervalMs: input.intervalMs,
			feeBps: config.broker.feeBps,
			slippageBps: config.broker.slippageBps,
			positionQuantity,
			averagePrice,
			lastTradeAt,
			pending: outcome === "ORDER_PENDING",
		});
		if (next.kind === "INVALID_BREAK_EVEN") throw Error(next.kind);
		if (next.kind === "TIGHTEN" && protection) {
			experiment.record(
				productId,
				closeAt,
				mark,
				protection,
				next.protection.stopLossPrice,
			);
			machine = {
				...machine,
				context: { ...machine.context, paperProtection: next.protection },
			};
		}
	}
	const daily = resolveCycleDailyRiskCompletion(
		"paper",
		result.dailyRiskWindow,
		result.dailyPnl,
		triggeredAt,
		paperValuationFor("paper", portfolio, lastPaperMark, triggeredAt),
	);
	update(agent, productId, {
		machine,
		dailyRiskWindow: daily.window,
		dailyPnl: daily.dailyPnl,
		previousIndicators: result.previousIndicators,
		lastCycle: agent.toCycleSummary(a, machine) ?? settled.lastCycle,
	});
	if (slot) agent.reportProductExposureFromState(slot);
	const exposures = agent.state.portfolioSession?.portfolio.context.exposure;
	const grossExposure = exposures
		? Object.values(exposures).reduce((sum, n) => sum + n, 0)
		: null;
	const protection = machine.context.paperProtection ?? null;
	const order = a.order
		? {
				clientOrderId: a.order.clientOrderId,
				side: a.order.side,
				type: a.order.type,
				quantity: a.order.quantity,
				limitPrice: a.order.limitPrice,
			}
		: null;
	if (order && outcome === "ORDER_CONFIRMED")
		settlements.push(receipt(sql, p, order, closeAt, mark, protection));
	if (order && outcome === "ORDER_PENDING") {
		p.pending = order;
		p.parentClose = closeAt;
	}
	const rejected = outcome === "RISK_REJECTED" || outcome === "ORDER_REJECTED";
	const rejection = a.risk?.status === "REJECTED" ? a.risk.reasonCode : refusal;
	if (rejected && !rejection) throw Error("MISSING_REJECTION");
	return {
		productId,
		closeAt,
		settlements,
		signals: (a.signals ?? []).map(
			({ strategyId, side, confidence, suggestedSize, reasonCode }) => ({
				strategyId,
				side,
				confidence,
				suggestedSize,
				reasonCode,
			}),
		),
		order,
		admission: rejected ? "REJECTED" : order ? "APPROVED" : "NO_ACTION",
		rejection,
		reservation: p.pending
			? store.contribution(productId, positionQuantity, mark) -
				Math.abs(positionQuantity) * mark
			: 0,
		dueAt: p.pending ? closeAt + input.intervalMs : null,
		cash,
		positionQuantity,
		averagePrice,
		equity: cash + positionQuantity * mark,
		realizedPnl: p.realized,
		dailyPnl: daily.dailyPnl,
		lastTradeAt,
		protection,
		grossExposure,
	};
}

async function run(
	input: ParityRun,
	recovery?: Recovery,
): Promise<ParityRow[]> {
	if (input.breakEvenDiagnostic && (input.breakoutDiagnostic || recovery))
		throw Error("INVALID_BREAK_EVEN");
	const grid = input.candles[input.products[0] ?? ""];
	if (
		!grid ||
		grid.length <= input.warmup ||
		input.intervalMs !== 300000 ||
		input.warmup !== 200 ||
		!input.allowShort ||
		!input.policy.allowShort ||
		!input.policy.enabled ||
		!input.policy.riskBudgetSizing ||
		input.policy.passiveExecution !== "NEXT_PRIMARY_CLOSE" ||
		new Set(input.products).size !== input.products.length
	)
		throw Error("INPUT");
	for (const product of input.products) {
		const series = input.candles[product];
		if (
			!series ||
			!input.snapshots[product] ||
			series.length !== grid.length ||
			series[0]?.start !== grid[0]?.start ||
			!validateMarketDataIntegrity(series, input.intervalMs, null).ok
		)
			throw Error("INPUT");
	}
	const pockets = input.products.map((product) => pocket(input, product));
	const dbs: DatabaseSync[] = [];
	function create(state: TradingAgentState) {
		const db = new DatabaseSync(":memory:");
		dbs.push(db);
		return localShell(db, state);
	}
	let now = 0;
	const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
	try {
		const portfolio =
			input.scope === "PORTFOLIO"
				? create(portfolioState(input, pockets))
				: null;
		const slots = pockets.map((p) => ({
			p,
			local:
				portfolio ??
				create({
					...INITIAL_AGENT_STATE,
					...p.runtime,
					configuration: p.config,
					enabled: true,
				}),
		}));
		const rows: ParityRow[] = [];
		for (let i = input.warmup; i < pockets[0]!.series.length; i++) {
			now = pockets[0]!.series[i]!.start + input.intervalMs + 1;
			// Le runtime bascule toutes les fenêtres UTC avant la première admission du lot.
			for (const {
				p,
				local: { agent },
			} of slots) {
				const id = p.config.productId;
				const r = runtime(agent, id);
				const daily = resolveCycleDailyRiskStart(
					"paper",
					r.dailyRiskWindow,
					r.dailyPnl,
					now,
					paperValuationFor("paper", r.portfolio, r.lastPaperMark, now),
				);
				update(agent, id, {
					dailyPnl: daily.dailyPnl,
					dailyRiskWindow: daily.window,
				});
				if (portfolio) agent.reportProductExposureFromState(id);
			}
			for (const { p, local } of slots)
				rows.push(await cycle(input, p, i, local, recovery));
			clock.mockClear();
		}
		return rows;
	} finally {
		clock.mockRestore();
		for (const db of dbs) db.close();
	}
}
export async function runAgent(input: ParityRun): Promise<ParityRow[]> {
	return run(input);
}
export async function runAgentRecovery(input: ParityRun) {
	const interruptions = { admissions: 0, commits: 0 };
	const rows = await run(input, interruptions);
	return { rows, ...interruptions };
}
function portfolioState(
	input: ParityRun,
	pockets: Pocket[],
): TradingAgentState {
	const parsed = parseMultiProductAgentConfiguration({
		...options(input),
		products: pockets.map((p) => ({
			productId: p.config.productId,
			risk: input.risk,
		})),
		portfolioRisk: input.portfolioRisk,
	});
	if (!parsed.ok) throw Error(parsed.error.code);
	const actor = createPortfolioMachineSession({
		products: input.products,
		limits: input.portfolioRisk,
	});
	actor.send({ type: "PORTFOLIO_STARTED" });
	const portfolio = actor.record;
	actor.stop();
	return {
		...INITIAL_AGENT_STATE,
		enabled: true,
		portfolioSession: {
			configuration: parsed.value,
			portfolio,
			products: Object.fromEntries(
				pockets.map((p) => [p.config.productId, p.runtime]),
			),
		},
	};
}
function runtime(agent: Shell, id: ProductId): PortfolioProductRuntime {
	const product = agent.state.portfolioSession?.products[id] ?? agent.state;
	if (!product.machine) throw Error("INVALID_MACHINE");
	return product as PortfolioProductRuntime;
}
function update(
	agent: Shell,
	id: ProductId,
	patch: Partial<PortfolioProductRuntime>,
) {
	const session = agent.state.portfolioSession;
	agent.state = session
		? {
				...agent.state,
				portfolioSession: {
					...session,
					products: {
						...session.products,
						[id]: { ...session.products[id]!, ...patch },
					},
				},
			}
		: { ...agent.state, ...patch };
}

function receipt(
	sql: SqlExecutor,
	p: Pocket,
	order: NonNullable<ParityRow["order"]>,
	parentClose: number,
	reference: number,
	protection: ParityRow["protection"],
): ParitySettlement {
	const { clientOrderId } = order;
	const row = sql<{
		status: string;
		execution_json: string | null;
	}>`SELECT status,execution_json FROM dodash_orders WHERE client_order_id=${clientOrderId}`[0];
	if (!row || !["EXPIRED", "CANCELLED", "CONFIRMED"].includes(row.status))
		throw Error("INVALID_SETTLEMENT");
	const submission: OrderSubmission | null = row.execution_json
		? JSON.parse(row.execution_json)
		: null;
	const confirmed = submission?.status === "CONFIRMED" ? submission : null;
	const fill = confirmed?.fill;
	if (row.status === "CONFIRMED" && fill?.clientOrderId !== clientOrderId)
		throw Error("INVALID_FILL_PROOF");
	p.realized += confirmed?.realizedPnl ?? 0;
	return {
		clientOrderId,
		parentClose,
		outcome: fill
			? "FILLED"
			: row.status === "EXPIRED"
				? "EXPIRED"
				: "CANCELLED",
		reason: fill
			? null
			: row.status === "EXPIRED"
				? "LIMIT_NOT_CROSSED"
				: "PRIOR_STOP",
		executedAt: fill?.executedAt ?? null,
		referencePrice: fill ? reference : null,
		price: fill?.price ?? null,
		quantity: fill?.quantity ?? null,
		fee: fill?.fee ?? null,
		protection,
	};
}
