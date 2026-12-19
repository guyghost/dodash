import {
	type Candle,
	err,
	type OrderIntent,
	ok,
	type ProductId,
	type Result,
	TIMEFRAME_MILLISECONDS,
} from "@dodash/domain";
import {
	type AiTrendBias,
	acceptPaperValuationMark,
	applyPaperBookCommand,
	assessLiveTradingAgentIdentity,
	classifyDurableBookPayload,
	type ControlPermissions,
	DASHBOARD_PNL_HISTORY_DEFAULT_LIMIT,
	DASHBOARD_PNL_HISTORY_MAX_CYCLES,
	type DashboardPnlHistoryResult,
	type DashboardPnlOrderRow,
	type DashboardPortfolioSummaryResult,
	type DurablePaperBook,
	type LivePreflightFailureReason,
	type MarketRetryWakePayload,
	normalizePaperValuationMark,
	type PaperValuationMark,
	type PaperBookResetAudit,
	planCycleWake,
	planPortfolioProductStaggerMs,
	projectDashboardPnlHistory,
	projectDecisionAdmission,
	projectPaperValuation,
	resolveCycleSchedule,
	resolveDailyRiskWindow,
	resolveMissedDecision,
	resolveRetryWake,
	selectPaperLeaderIndicators,
	shouldRecoverDurablePortfolio,
	shouldStartPendingCycle,
	type TradingCycleEvent,
	type WorkflowError,
} from "@dodash/models";
import type { RiskDecision } from "@dodash/risk";
import { Agent } from "agents";
import { requestGatewayDecision } from "./ai-decision-gateway.js";
import {
	parseCalibrationQuery,
	planOutcomeFetchWindows,
	resolveTrendOutcomes,
	type TrendOutcomeRow,
	type TrendSignalRow,
} from "./ai-trend-calibration.js";
import type { AiTrendCollection } from "./ai-trend-producer.js";
import {
	AI_TREND_CANDLE_LIMIT,
	AI_TREND_SIGNALS_SCHEMA,
	type AiTrendSignalRecord,
	collectTrendSignal,
	collectTrendSignalV2,
	resolveTrendTimeframe,
} from "./ai-trend-producer.js";
import {
	collectRetrospectiveTrendSignals,
	collectRetrospectiveTrendSignalsV2,
	fetchCandlesViaMarketService,
	parseRetrospectiveCommand,
	type RetrospectiveCollectReport,
} from "./ai-trend-retrospective.js";
import {
	type CoinbaseProtectedSellCheckpoint,
	type CoinbaseProtectedSellPersistence,
	executeCoinbaseKill,
	executeCoinbaseProtectedSell,
} from "./coinbase-control.js";
import {
	COINBASE_CREATE_ORDER_PATH,
	type CoinbaseExecutionSettings,
	type CoinbaseProtectionPlan,
	coinbaseOrderPath,
	confirmCoinbaseProtectiveOrder,
	createCoinbaseAuthorization,
	getCoinbaseOrder,
	resolveCoinbaseSettings,
	submitCoinbaseOrder,
} from "./coinbase-execution.js";
import {
	type CoinbaseLivePreflightReport,
	preflightCoinbaseLive,
} from "./coinbase-preflight.js";
import {
	type AgentConfiguration,
	admitAgentConfiguration,
	admitHyperliquidPerpAgent,
	isMultiProductConfigurationInput,
	parseAgentConfiguration,
	parseMultiProductAgentConfiguration,
	projectProductSlotConfiguration,
} from "./configuration.js";
import {
	type PerpOrderRequestResult,
	recoverPerpOrders,
	submitPerpOrderIntent,
	toPerpIntent,
} from "./hyperliquid-control.js";
import {
	derivePerpRiskGate,
	fetchHyperliquidAccountState,
	hyperliquidCoin,
} from "./hyperliquid-execution.js";
import {
	createHyperliquidPerpRunner,
	type HyperliquidPerpRunner,
} from "./hyperliquid-orchestrator.js";
import {
	type HyperliquidExecutionSettings,
	resolveHyperliquidSettings,
} from "./hyperliquid-settings.js";
import {
	createSqlitePerpOrderStore,
	PERP_FILLS_SCHEMA,
	PERP_ORDERS_SCHEMA,
	type PerpOrderSqlAdapter,
} from "./hyperliquid-store.js";
import { runTradingCycle } from "./interpreter.js";
import {
	createTradingMachineSession,
	type PersistedTradingMachine,
	type TradingMachineSession,
} from "./machine-session.js";
import {
	createOperatorNotificationDeduper,
	emitOperatorNotifications,
	type OperatorNotificationSourceKind,
	resolveOperatorNotificationSettings,
} from "./operator-notifications.js";
import { PaperEvidenceStore } from "./paper-cycle-evidence.js";
import {
	orderProductsLeaderFirst,
	persistPaperOrderOutcome,
	reconcilePaperOrder as reconcileStoredPaperOrder,
	type SqlExecutor,
	submitPaperOrder as submitStoredPaperOrder,
} from "./paper-order-store.js";
import { PassiveStore } from "./passive-store.js";
import {
	carryPaperProductRuntime,
	createPortfolioMachineSession,
	initialProductRuntime,
	overlayDurablePaperPosition,
	type PersistedPortfolioMachine,
	type PortfolioSessionState,
	portfolioEventForProductPhase,
	portfolioProductIds,
	productGrossExposure,
	projectDurablePaperBook,
	projectPortfolioSessionSummary,
	proposePortfolioRisk,
	resolveRestoredPortfolioSession,
	samePortfolioProductIds,
	sendPortfolioEvent,
} from "./portfolio-runtime.js";
import {
	type AgentStateSnapshot,
	type CycleInvocationIdentity,
	type CycleSummary,
	INITIAL_AGENT_STATE,
	machineIsEnabled,
	type PortfolioProductRuntime,
	paperValuationFor,
	portfolioIsEnabled,
	resolveCycleDailyRiskCompletion,
	resolveCycleDailyRiskStart,
	resolveCycleInvocation,
	resolveLiveStartContinuity,
	scheduleMatches,
	type TradingAgentState,
	toAgentStateSnapshot,
} from "./state.js";
import {
	brokerRejectionCodeOf,
	emitTradingTelemetry,
	projectMissedDecisionTelemetry,
	type TradingTelemetryEvent,
	type TradingTelemetrySink,
} from "./telemetry.js";
import { createTradingCycleEffects } from "./trading-effects.js";
import type {
	CycleArtifacts,
	ExecutionAuthorization,
	MarketSnapshot,
	OrderSubmission,
	PaperSettlement,
	PassiveWake,
	TradingCycleEffects,
} from "./types.js";
import {
	executionWorkflowError,
	reconciliationWorkflowError,
	storageWorkflowError,
} from "./workflow-errors.js";

export interface TradingEnv extends Env {
	readonly INTERNAL_SERVICE_TOKEN: string;
	readonly CONTROL_API_TOKEN: string;
	readonly LIVE_TRADING_ENABLED?: string;
	readonly COINBASE_API_BASE_URL?: string;
	readonly COINBASE_API_KEY_ID?: string;
	readonly COINBASE_API_PRIVATE_KEY?: string;
	readonly COINBASE_PORTFOLIO_ID?: string;
	readonly HYPERLIQUID_PERP_TRADING_ENABLED?: string;
	readonly HYPERLIQUID_AGENT_PRIVATE_KEY?: string;
	readonly HYPERLIQUID_WALLET_ADDRESS?: string;
	readonly HYPERLIQUID_TESTNET?: string;
	readonly HYPERLIQUID_API_BASE_URL?: string;
	/** Clé du AI Gateway de Vercel (secret) : active le producteur SHADOW. */
	readonly AI_GATEWAY_KEY?: string;
	/** Mode figé par déploiement (models/ai-trend-signal.md §4) : DISABLED éteint la production. */
	readonly AI_TREND_MODE?: string;
	/** Grille propre du signal (amendement 2026-10-30) : défaut = timeframe du produit. */
	readonly AI_TREND_TIMEFRAME?: string;
	/** Batterie v2 en parallèle de v1 (§9, A/B) : "true" active la double collecte. */
	readonly AI_TREND_V2?: string;
	/** SHA du déploiement (wrangler --var BUILD_SHA:…) : sonde anti-DO-épinglé. */
	readonly BUILD_SHA?: string;
	readonly CF_VERSION_METADATA?: { readonly id: string };
	readonly TRADING_TELEMETRY?: TradingTelemetrySink;
	readonly OPERATOR_NOTIFY_WEBHOOK_URL?: string;
	readonly OPERATOR_NOTIFY_SECRET?: string;
}

export type AgentCommandResult =
	| { readonly ok: true; readonly state: AgentStateSnapshot }
	| {
			readonly ok: false;
			readonly error: {
				readonly code:
					| "INVALID_CONFIGURATION"
					| "INVALID_STATE"
					| "LIVE_PRODUCT_NOT_ALLOWED"
					| "LIVE_POLICY_MISMATCH"
					| "LIVE_AGENT_NAME_MISMATCH"
					| "LIVE_EXECUTION_UNAVAILABLE"
					| "NOT_CONFIGURED"
					| "CONTROL_PERMISSION_REQUIRED"
					| "PERP_PRODUCT_NOT_ALLOWED"
					| "PERP_POLICY_MISMATCH"
					| "PERP_ADMISSION_REQUIRED"
					| "HYPERLIQUID_EXECUTION_UNAVAILABLE"
					| "MULTI_PRODUCT_LIVE_UNSUPPORTED"
					| "MULTI_PRODUCT_UNSUPPORTED";
			};
	  };

export type LivePreflightCommandResult =
	| { readonly ok: true; readonly report: CoinbaseLivePreflightReport }
	| {
			readonly ok: false;
			readonly error: {
				readonly code:
					| "CONTROL_PERMISSION_REQUIRED"
					| "INVALID_CONFIGURATION"
					| "LIVE_PRODUCT_NOT_ALLOWED"
					| "LIVE_POLICY_MISMATCH"
					| "LIVE_AGENT_NAME_MISMATCH"
					| "PREFLIGHT_UNAVAILABLE"
					| LivePreflightFailureReason;
			};
			readonly report?: CoinbaseLivePreflightReport;
	  };

const storageError = storageWorkflowError;
const executionError = executionWorkflowError;
const reconciliationError = (retryable = true): WorkflowError =>
	reconciliationWorkflowError("RECONCILIATION_FAILURE", retryable);

type ApprovedRiskDecision = Extract<
	RiskDecision,
	{ readonly status: "APPROVED" }
>;

const protectionFromRisk = (
	riskDecision: ApprovedRiskDecision,
): CoinbaseProtectionPlan =>
	Object.freeze({
		stopLossPrice: riskDecision.stopLossPrice,
		takeProfitPrice: riskDecision.takeProfitPrice,
	});

const parseJson = <T>(raw: string): T | null => {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
};

const PAPER_BOOK_ROW_ID = "session";

const deferredPaper = (configuration?: Pick<AgentConfiguration, "executionMode" | "passiveExecution"> | null) =>
	configuration?.executionMode === "paper" && configuration.passiveExecution === "NEXT_PRIMARY_CLOSE";

interface ActiveTradingCycle {
	session: TradingMachineSession | null;
	completion: Promise<void>;
}

export class TradingAgent extends Agent<TradingEnv, TradingAgentState> {
	override initialState = INITIAL_AGENT_STATE;
	private activeCycles?: Map<string, ActiveTradingCycle>;

	private async runExclusiveCycle(
		key: string,
		execute: (active: ActiveTradingCycle) => Promise<void>,
	): Promise<void> {
		this.activeCycles ??= new Map();
		const cycles = this.activeCycles;
		const running = cycles.get(key);
		if (running !== undefined) return running.completion;
		const active: ActiveTradingCycle = {
			session: null,
			completion: Promise.resolve(),
		};
		cycles.set(key, active);
		try {
			active.completion = execute(active);
			await active.completion;
		} finally {
			active.session?.stop();
			cycles.delete(key);
		}
	}

	/**
	 * Toute écriture d'état recopié le book paper dans une table dédiée.
	 * Un blob SDK réinitialisé se reconstruit depuis cette copie (INV-B3).
	 */
	override setState(next: TradingAgentState): void {
		super.setState(next);
		this.persistValidatedPaperSession(next);
	}

	private readonly operatorNotificationDeduper =
		createOperatorNotificationDeduper();

	/**
	 * Effet de bord de sortie (dao #23) : ajoute la notification opérateur à
	 * l'émission télémétrie. Fire-and-forget : ne peut pas changer une
	 * transition ni bloquer le cycle.
	 */
	private emitOperatorSideEffects(
		kind: OperatorNotificationSourceKind,
		event: TradingTelemetryEvent,
	): void {
		const settings = resolveOperatorNotificationSettings(this.env);
		emitOperatorNotifications(
			settings.ok ? settings.value : undefined,
			kind,
			event,
			this.operatorNotificationDeduper,
		);
	}

	private ensureTradingPersistenceSchema(): void {
		this.sql`
      CREATE TABLE IF NOT EXISTS dodash_cycles (
        cycle_id TEXT PRIMARY KEY,
        triggered_at INTEGER NOT NULL,
        completed_at INTEGER,
        phase TEXT NOT NULL,
        outcome TEXT NOT NULL,
        artifacts_json TEXT NOT NULL,
        error_json TEXT,
        product_id TEXT,
        updated_at INTEGER NOT NULL
      )
    `;
		this.sql`
      CREATE TABLE IF NOT EXISTS dodash_orders (
        client_order_id TEXT PRIMARY KEY,
        cycle_id TEXT NOT NULL,
        intent_json TEXT NOT NULL,
        status TEXT NOT NULL,
        exchange_order_id TEXT,
        execution_json TEXT,
        product_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;
		// §9.7 : tables existantes étendues du productId — migration
		// idempotente pour les instances créées avant le branchement.
		this.ensureProductIdColumn("dodash_cycles");
		this.ensureProductIdColumn("dodash_orders");
		this.sql`
      CREATE INDEX IF NOT EXISTS idx_dodash_cycles_triggered_at
      ON dodash_cycles (triggered_at DESC)
    `;
		this.sql`
      CREATE INDEX IF NOT EXISTS idx_dodash_cycles_outcome_triggered_at
      ON dodash_cycles (outcome, triggered_at DESC)
    `;
		this.sql`
      CREATE INDEX IF NOT EXISTS idx_dodash_confirmed_completed_at
      ON dodash_cycles (completed_at DESC) WHERE outcome = 'ORDER_CONFIRMED'
    `;
		this.sql`
      CREATE INDEX IF NOT EXISTS idx_dodash_orders_cycle_id
      ON dodash_orders (cycle_id)
    `;
		this.sql`
      CREATE TABLE IF NOT EXISTS dodash_sell_workflows (
        client_order_id TEXT PRIMARY KEY,
        checkpoint_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;
		this.ctx.storage.sql.exec(PERP_ORDERS_SCHEMA);
		// dao #31 : fills perp — migration additive (CREATE TABLE IF NOT
		// EXISTS), idempotente, aucune ligne existante modifiée (C1).
		this.ctx.storage.sql.exec(PERP_FILLS_SCHEMA);
		// Producteur SHADOW (models/ai-trend-signal.md §3-4) : signaux persistés,
		// jamais consommés — table additive, idempotente.
		this.ctx.storage.sql.exec(AI_TREND_SIGNALS_SCHEMA);
		// Migrations additives (§7.A collection, §9 question_version/threshold_bps)
		// pour les instances créées avant les collecteurs correspondants.
		this.ensureAiTrendColumn("collection", "TEXT NOT NULL DEFAULT 'SHADOW'");
		this.ensureAiTrendColumn("question_version", "TEXT NOT NULL DEFAULT 'v1'");
		this.ensureAiTrendColumn("threshold_bps", "REAL");
		// §9 : la PK doit distinguer v1/v2 — reconstruction idempotente.
		this.migrateAiTrendSignalsPrimaryKey();
		this.ensurePaperBookSchema();
		if (
			this.state?.configuration?.executionMode === "paper" ||
			this.state?.portfolioSession?.configuration?.executionMode === "paper"
		) {
			this.paperEvidence.ensureSchema();
			if (this.passiveEnabled) this.passiveStore.ensureSchema();
		}
		console.log(
			JSON.stringify({
				event: "agent_boot",
				agentId: this.name,
				buildSha: this.env.BUILD_SHA ?? "unknown",
			}),
		);
	}

	/**
	 * Reconstruction idempotente de ai_trend_signals avec la PK
	 * (product_id, candle_closed_at, question_version) : sans elle, une
	 * ligne v2 d'une même bougie écraserait (ou serait droppée face à) la
	 * ligne v1 — l'A/B §9 exigerait des lignes distinctes.
	 */
	private migrateAiTrendSignalsPrimaryKey(): void {
		const pk = this.ctx.storage.sql
			.exec("PRAGMA table_info(ai_trend_signals)")
			.toArray() as unknown as readonly { name: string; pk: number }[];
		const pkColumns = pk
			.filter((column) => column.pk > 0)
			.map((column) => column.name)
			.sort();
		if (pkColumns.length === 4 && pkColumns.includes("timeframe")) {
			return;
		}
		// Idempotence : une table orpheline d'un crash précédent est purgée.
		this.ctx.storage.sql.exec('DROP TABLE IF EXISTS ai_trend_signals_rekeyed');
		this.ctx.storage.sql.exec(`
      CREATE TABLE ai_trend_signals_rekeyed (
        product_id TEXT NOT NULL,
        candle_closed_at INTEGER NOT NULL,
        observed_at INTEGER NOT NULL,
        bias TEXT NOT NULL,
        probability REAL NOT NULL,
        provider TEXT NOT NULL,
        latency_ms INTEGER,
        input_tokens INTEGER,
        collection TEXT NOT NULL DEFAULT 'SHADOW',
        question_version TEXT NOT NULL DEFAULT 'v1',
        timeframe TEXT NOT NULL DEFAULT 'ONE_MINUTE',
        threshold_bps REAL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (product_id, candle_closed_at, question_version, timeframe)
      )
    `);
		this.ctx.storage.sql.exec(
			"INSERT OR IGNORE INTO ai_trend_signals_rekeyed SELECT product_id, candle_closed_at, observed_at, bias, probability, provider, latency_ms, input_tokens, collection, question_version, 'ONE_MINUTE', threshold_bps, created_at FROM ai_trend_signals",
		);
		this.ctx.storage.sql.exec("DROP TABLE ai_trend_signals");
		this.ctx.storage.sql.exec(
			"ALTER TABLE ai_trend_signals_rekeyed RENAME TO ai_trend_signals",
		);
	}

	/** Migration additive : colonne de ai_trend_signals (§7.A, §9). */
	private ensureAiTrendColumn(name: string, definition: string): void {
		const columns = this.ctx.storage.sql
			.exec("PRAGMA table_info(ai_trend_signals)")
			.toArray() as unknown as readonly { name: string }[];
		if (!columns.some((column) => column.name === name)) {
			this.ctx.storage.sql.exec(
				`ALTER TABLE ai_trend_signals ADD COLUMN ${name} ${definition}`,
			);
		}
	}

	private get paperEvidence(): PaperEvidenceStore {
		const sql: SqlExecutor = this.paperSql ??
			((strings, ...values) => this.sql(strings, ...values));
		return new PaperEvidenceStore(sql, this.name, this.env);
	}

	private get passiveEnabled(): boolean {
		return deferredPaper(this.state.portfolioSession?.configuration ?? this.state.configuration);
	}

	private get passiveStore(): PassiveStore {
		return new PassiveStore(this.paperSql, this.paperEvidence,
			(fn) => this.ctx.storage.transactionSync(fn),
			(notice) => emitTradingTelemetry(this.env.TRADING_TELEMETRY, {
				schemaVersion: 4, type: "passive.settled", phase: "completed",
				agentId: this.name, executionMode: "paper", passiveExecution: "NEXT_PRIMARY_CLOSE",
				cycleId: notice.cycleId, productId: notice.productId, triggeredAt: notice.triggeredAt,
				timestamp: notice.effectiveAt, latencyMs: Math.max(0, notice.completedAt - notice.effectiveAt),
				outcome: notice.outcome, executionObserved: notice.outcome === "ORDER_CONFIRMED",
				positionQuantity: notice.positionQuantity, openOrderCount: 0,
				errorCode: null, brokerRejectionCode: null, dailyPnl: null, accountEquity: null,
				otherExposureNotional: null, consolidatedExposureNotional: null, exposureQuality: "unavailable",
				valuationQuality: "unavailable", valuationPriceSource: "NONE", valuationPrice: null,
				valuationObservedAt: null, valuationAgeMs: null,
			}));
	}

	/** INV-B2 : vérifier aussi lors de la sortie de la convention différée. */
	private capitalLocked(nextDeferred: boolean, source = this.state.portfolioSession): boolean {
		const current = deferredPaper(source?.configuration ?? this.state.configuration);
		if (!current && !nextDeferred) return false;
		const store = this.passiveStore;
		store.ensureSchema();
		if (store.blocked()) return true;
		// Contrairement à onStart, un /start mono réensemence le capital.
		if (source === null && this.state.portfolio.positionQuantity !== 0) return true;
		if (current === nextDeferred) return false;
		if (this.sql`SELECT 1 FROM dodash_orders WHERE status IN ('INTENT_PERSISTED', 'PENDING') LIMIT 1`.length) return true;
		return source !== null && Object.values(source.products).some((p) => p.portfolio.positionQuantity !== 0);
	}

	/** La transaction du fill peut avoir survécu à la publication de l'état SDK. */
	private recoverPassiveBooks(): void {
		const session = this.state.portfolioSession;
		if (session === null) this.syncPassiveBook();
		else for (const id of portfolioProductIds(session)) this.syncPassiveBook(id);
	}

	private syncPassiveBook(slot?: ProductId, wake?: { at: number; market?: MarketSnapshot }): void {
		const session = this.state.portfolioSession;
		const current = slot === undefined ? this.state : session?.products[slot];
		const productId = slot ?? this.state.configuration?.productId;
		if (!productId || !current?.machine) throw new Error("PERSISTENCE_FAILURE");
		const store = this.passiveStore;
		const latest = store.latestBook(productId);
		if (!latest && !wake) return;
		const newer = latest && latest.revision > (current.paperRevision ?? 0) ? latest : null;
		const portfolio = newer?.portfolio ?? current.portfolio;
		const machine = newer ? {
			...current.machine,
			context: { ...current.machine.context, paperProtection: newer.paperProtection },
		} : current.machine;
		const lastPaperMark = acceptPaperValuationMark(wake?.market?.valuationMark, current.lastPaperMark);
		const at = wake?.at ?? Date.now();
		const risk = resolveCycleDailyRiskStart("paper", current.dailyRiskWindow, current.dailyPnl, at,
			paperValuationFor("paper", portfolio, lastPaperMark, at));
		const updated = {
			machine, portfolio, lastPaperMark,
			paperRevision: newer?.revision ?? current.paperRevision ?? 0,
			lastTradeAt: newer?.lastTradeAt ?? current.lastTradeAt,
			dailyRiskWindow: risk.window, dailyPnl: risk.dailyPnl,
		};
		this.ctx.storage.transactionSync(() => {
			if (slot === undefined) {
				this.setState({ ...this.state, ...updated, enabled: machineIsEnabled(machine.value), updatedAt: at });
			} else {
				const product = session?.products[slot];
				if (!session || !product) throw new Error("PERSISTENCE_FAILURE");
				const next = { ...session, products: { ...session.products, [slot]: { ...product, ...updated } } };
				this.setState({ ...this.state, portfolioSession: next, enabled: portfolioIsEnabled(next), updatedAt: at });
			}
			if (latest) store.applied(productId, latest.revision);
		});
	}

	private passiveEffects(configuration: AgentConfiguration, slot?: ProductId): Pick<
		Parameters<typeof createTradingCycleEffects>[0], "settlePassiveBeforeDecision" | "cancelPassiveOrder"
	> {
		if (!deferredPaper(configuration)) return {};
		const productId = configuration.productId;
		return {
			settlePassiveBeforeDecision: async (artifacts, evaluatedAt): Promise<Result<PassiveWake, WorkflowError>> => {
				try {
					const runtime = () => slot === undefined ? this.state : this.state.portfolioSession?.products[slot];
					this.syncPassiveBook(slot);
					const before = runtime();
					if (!before?.machine) return err(storageError(false));
					const store = this.passiveStore;
					if (!before.machine.context.permissions.canTrade) store.cancel("PERMISSION_REVOKED", productId);
					const result = store.settle(artifacts, configuration, before.portfolio, evaluatedAt);
					if (!result.ok) return result;
					if (result.value === "WAIT") return ok({ kind: "WAIT" });
					this.syncPassiveBook(slot, { at: evaluatedAt, ...(artifacts.market && { market: artifacts.market }) });
					if (slot !== undefined) this.reportProductExposureFromState(slot);
					const current = runtime();
					if (!current?.machine) return err(storageError(false));
					const reduction = store.reduction(productId);
					return ok({
						kind: "READY", portfolio: current.portfolio, lastTradeAt: current.lastTradeAt,
						paperProtection: current.machine.context.paperProtection ?? null,
						dailyRiskWindow: current.dailyRiskWindow, dailyPnl: current.dailyPnl,
						revision: current.paperRevision ?? 0, ...(reduction && { reduction }),
					});
				} catch {
					return err(storageError());
				}
			},
			cancelPassiveOrder: async (mode) => {
				try {
					if (mode !== "none") this.passiveStore.cancel(mode === "stop" ? "STOP_REQUESTED"
						: mode === "kill-switch" ? "KILL_SWITCH_ENGAGED" : "PERMISSION_REVOKED", productId);
					this.syncPassiveBook(slot);
					return ok(undefined);
				} catch {
					return err(storageError());
				}
			},
		};
	}

	private applyCapitalState(
		next: TradingAgentState,
		replacePaperBook: boolean,
	): void {
		if (
			next.configuration?.executionMode !== "paper" &&
			next.portfolioSession?.configuration.executionMode !== "paper"
		) {
			this.setState(next);
			return;
		}
		const evidence = this.paperEvidence;
		evidence.ensureSchema();
		if (!replacePaperBook) {
			this.setState(next);
			return;
		}
		this.ctx.storage.transactionSync(() => {
			// Ne pas publier le nouvel état mémoire si l'écriture de session échoue.
			evidence.rotateSession();
			this.setState(next);
		});
	}

	private ensurePaperBookSchema(): void {
		this.sql`
      CREATE TABLE IF NOT EXISTS dodash_paper_book (
        id TEXT PRIMARY KEY,
        session_json TEXT NOT NULL,
        book_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;
		this.sql`
      CREATE TABLE IF NOT EXISTS dodash_paper_book_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `;
	}

	/**
	 * N'écrit la copie durable que pour une session qui passe la restauration.
	 * Un échec SQLite est journalisé : l'état SDK déjà accepté n'est pas annulé.
	 */
	private persistValidatedPaperSession(next: TradingAgentState): void {
		try {
			if (next.portfolioRestoreError !== null || next.portfolioSession === null) {
				return;
			}
			const restored = resolveRestoredPortfolioSession(next.portfolioSession);
			if (!restored.ok) {
				if (deferredPaper(next.portfolioSession.configuration)) throw new Error("PERSISTENCE_FAILURE");
				return;
			}
			this.persistDurablePaperSession(restored.session);
		} catch (error) {
			// Une révision différée ne peut pas être acquittée si sa copie durable a échoué.
			if (deferredPaper(next.portfolioSession?.configuration)) throw error;
			console.error(
				"PAPER_BOOK_PERSIST_FAILED",
				error instanceof Error ? error.message : "unknown",
			);
		}
	}

	private persistDurablePaperSession(session: PortfolioSessionState): void {
		this.ensurePaperBookSchema();
		const book = projectDurablePaperBook(session);
		this.sql`
      INSERT OR REPLACE INTO dodash_paper_book (id, session_json, book_json, updated_at)
      VALUES (
        ${PAPER_BOOK_ROW_ID},
        ${JSON.stringify(session)},
        ${JSON.stringify(book)},
        ${Date.now()}
      )
    `;
	}

	private retireDurablePaperBook(): void {
		try {
			this.ensurePaperBookSchema();
			this.sql`DELETE FROM dodash_paper_book WHERE id = ${PAPER_BOOK_ROW_ID}`;
		} catch (error) {
			console.error(
				"PAPER_BOOK_RETIRE_FAILED",
				error instanceof Error ? error.message : "unknown",
			);
		}
	}

	private readPaperBookRow():
		| { readonly status: "missing" }
		| { readonly status: "read_failed" }
		| { readonly status: "present"; readonly sessionJson: string; readonly bookJson: string } {
		try {
			this.ensurePaperBookSchema();
			const rows = this.sql`
        SELECT session_json, book_json FROM dodash_paper_book WHERE id = ${PAPER_BOOK_ROW_ID}
      ` as unknown as readonly { session_json?: string; book_json?: string }[];
			const row = rows[0];
			if (row === undefined) return { status: "missing" };
			if (typeof row.session_json !== "string") return { status: "read_failed" };
			return {
				status: "present",
				sessionJson: row.session_json,
				bookJson: typeof row.book_json === "string" ? row.book_json : "",
			};
		} catch (error) {
			console.error(
				"PAPER_BOOK_READ_FAILED",
				error instanceof Error ? error.message : "unknown",
			);
			return { status: "read_failed" };
		}
	}

	private readDurablePaperSession(): PortfolioSessionState | null {
		const row = this.readPaperBookRow();
		if (row.status !== "present") return null;
		const parsed = parseJson<unknown>(row.sessionJson);
		if (parsed === null) return null;
		const restored = resolveRestoredPortfolioSession(parsed);
		return restored.ok ? restored.session : null;
	}

	private loadDurablePaperBook():
		| { readonly status: "missing" }
		| { readonly status: "unreadable" }
		| { readonly status: "ready"; readonly book: DurablePaperBook } {
		const row = this.readPaperBookRow();
		if (row.status === "missing") return classifyDurableBookPayload("missing", null);
		if (row.status === "read_failed") return classifyDurableBookPayload("read_failed", null);
		return classifyDurableBookPayload("present", parseJson<unknown>(row.bookJson));
	}

	private appendPaperBookAudit(audit: PaperBookResetAudit): void {
		this.ensurePaperBookSchema();
		this.sql`
      INSERT INTO dodash_paper_book_audit (event, payload_json, created_at)
      VALUES (${audit.event}, ${JSON.stringify(audit)}, ${Date.now()})
    `;
	}

	private ensureProductIdColumn(table: string): void {
		const columns = this.ctx.storage.sql
			.exec(`PRAGMA table_info(${table})`)
			.toArray() as unknown as readonly { name: string }[];
		if (!columns.some((column) => column.name === "product_id")) {
			this.ctx.storage.sql.exec(
				`ALTER TABLE ${table} ADD COLUMN product_id TEXT`,
			);
		}
	}

	/**
	 * Restauration fail-closed de la session portefeuille (C3, règle
	 * models/agent-runtime.md) : tout champ ajouté est normalisé ; un
	 * instantané invalide est un refus fermé explicite — jamais un
	 * démarrage dégradé silencieux.
	 */
	private restorePortfolioSession(): void {
		const rawTopLevelMark = (this.state as { lastPaperMark?: unknown })
			.lastPaperMark;
		const normalizedTopLevelMark = normalizePaperValuationMark(rawTopLevelMark);
		if (this.state.lastPaperMark !== normalizedTopLevelMark) {
			this.setState({ ...this.state, lastPaperMark: normalizedTopLevelMark });
		}
		const persisted =
			(this.state as { portfolioSession?: unknown }).portfolioSession ?? null;
		if (persisted === null) {
			// Instantané legacy : normalisation unique des champs ajoutés
			// (règle models/agent-runtime.md) — aucune écriture si déjà fait.
			if (
				this.state.portfolioSession !== null ||
				this.state.portfolioRestoreError !== null
			) {
				this.setState({
					...this.state,
					portfolioSession: null,
					portfolioRestoreError: null,
				});
			}
			return;
		}
		const restored = resolveRestoredPortfolioSession(persisted);
		if (restored.ok) {
			this.setState({
				...this.state,
				portfolioSession: restored.session,
				portfolioRestoreError: null,
			});
			return;
		}
		console.error(
			JSON.stringify({
				type: "PORTFOLIO_RESTORE_FAILED",
				reason: restored.reason,
			}),
		);
		// INV-B4 : désarmer sans effacer le book. Le capital initial n'est pas un repli.
		this.setState({
			...this.state,
			portfolioRestoreError: restored.reason,
			enabled: false,
			updatedAt: Date.now(),
		});
	}

	override async onStart(): Promise<void> {
		this.ensureTradingPersistenceSchema();
		if (shouldRecoverDurablePortfolio(this.state)) {
			const recovered = this.readDurablePaperSession();
			if (recovered !== null) {
				this.paperEvidence.ensureSchema();
				this.setState({
					...this.state,
					portfolioSession: recovered,
					enabled: portfolioIsEnabled(recovered),
					portfolioRestoreError: null,
					updatedAt: Date.now(),
				});
			}
		}
		this.restorePortfolioSession();
		const single = this.state.configuration;
		if (single?.passiveExecution !== undefined && (
			!parseAgentConfiguration(single).ok ||
			(this.state.paperRevision !== undefined &&
				(!Number.isSafeInteger(this.state.paperRevision) || this.state.paperRevision < 0))
		)) {
			this.setState({ ...this.state, enabled: false, portfolioRestoreError: "INVALID_PORTFOLIO_SNAPSHOT" });
			return;
		}
		if (this.passiveEnabled && this.state.portfolioRestoreError === null) {
			this.passiveStore.ensureSchema();
			const session = this.state.portfolioSession;
			if (session) {
				for (const id of portfolioProductIds(session)) {
					if (session.products[id]?.machine.context.permissions.canTrade === false) {
						this.passiveStore.cancel("PERMISSION_REVOKED", id);
					}
				}
			} else if (this.state.machine?.context.permissions.canTrade === false) {
				this.passiveStore.cancel("PERMISSION_REVOKED");
			}
			this.recoverPassiveBooks();
		}
		this.persistValidatedPaperSession(this.state);
		const portfolio = this.state.portfolioSession;
		if (this.state.enabled && portfolio !== null) {
			await this.ensureIntervalSchedule(
				portfolio.configuration.intervalSeconds,
			);
			return;
		}
		if (this.state.enabled && this.state.configuration !== null) {
			await this.ensureIntervalSchedule(
				this.state.configuration.intervalSeconds,
			);
		}
	}

	private perpSqlAdapter(): PerpOrderSqlAdapter {
		const raw = this.ctx.storage.sql;
		return {
			run: (query, params) => {
				raw.exec(query, ...params);
			},
			all: <T>(query: string, params: readonly unknown[]): readonly T[] =>
				raw
					.exec<Record<string, string | number | null>>(query, ...params)
					.toArray() as T[],
		};
	}

	async submitPerpOrderIntent(
		input: unknown,
		permissions: ControlPermissions,
	): Promise<PerpOrderRequestResult> {
		this.ensureTradingPersistenceSchema();
		return submitPerpOrderIntent({
			input,
			permissions,
			settingsInput: this.env,
			sql: this.perpSqlAdapter(),
			now: () => Date.now(),
		});
	}

	private async recoverPendingPerpOrders(): Promise<void> {
		try {
			const report = await recoverPerpOrders({
				settingsInput: this.env,
				sql: this.perpSqlAdapter(),
				now: () => Date.now(),
			});
			if (!report.unavailable && report.unresolved > 0) {
				console.log(JSON.stringify({ type: "PERP_RECOVERY", ...report }));
			}
		} catch (error) {
			// La reprise repartira au prochain tick : aucune resoumission n'est
			// jamais déclenchée par un échec de réconciliation.
			console.error(
				"PERP_RECOVERY_FAILED",
				error instanceof Error ? error.message : "unknown",
			);
		}
	}

	override validateStateChange(
		_nextState: TradingAgentState,
		source: Parameters<
			Agent<TradingEnv, TradingAgentState>["validateStateChange"]
		>[1],
	): void {
		if (source !== "server") {
			throw new Error("Client-originated trading state changes are forbidden");
		}
	}

	override shouldConnectionBeReadonly(): boolean {
		return true;
	}

	async startAgent(
		configurationInput: unknown,
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		this.ensureTradingPersistenceSchema();
		// Branchement runtime multi-produits (models/multi-product-portfolio.md
		// §9) : N ≥ 2 créneaux pilotent le portefeuille ; N = 1 suit la voie
		// legacy normalisée, sémantique strictement identique (C2).
		if (isMultiProductConfigurationInput(configurationInput)) {
			return this.startPortfolioAgent(configurationInput, permissions);
		}
		const configuration = parseAgentConfiguration(configurationInput);
		if (!configuration.ok) {
			return { ok: false, error: { code: "INVALID_CONFIGURATION" } };
		}

		const currentPhase = this.state.machine?.value ?? "stopped";
		if (currentPhase !== "stopped") {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		const portfolio = this.state.portfolioSession;
		if (portfolio !== null) {
			// Un top-level machine absent n'est pas un portefeuille arrêté.
			// Le book multi-produits ne cède qu'après un reset explicite.
			if (
				this.state.portfolioRestoreError !== null ||
				this.state.paperBookUnlocked !== true ||
				portfolioIsEnabled(portfolio)
			) {
				return { ok: false, error: { code: "INVALID_STATE" } };
			}
		} else {
			// Blob d'état perdu : le book SQL peut encore porter les positions.
			// Un /start mono-produit ne doit pas l'effacer.
			const durable = this.loadDurablePaperBook();
			if (durable.status !== "missing") {
				return { ok: false, error: { code: "INVALID_STATE" } };
			}
		}

		const admission = admitAgentConfiguration(configuration.value);
		if (configuration.value.executionMode === "perp") {
			const perpAdmission = admitHyperliquidPerpAgent(configuration.value);
			if (perpAdmission.status === "REJECTED") {
				return { ok: false, error: { code: perpAdmission.reasonCode } };
			}
			if (!resolveHyperliquidSettings(this.env).ok) {
				return {
					ok: false,
					error: { code: "HYPERLIQUID_EXECUTION_UNAVAILABLE" },
				};
			}
		} else if (admission.status === "REJECTED") {
			return { ok: false, error: { code: admission.reasonCode } };
		}
		if (configuration.value.executionMode === "live") {
			const identityAdmission = assessLiveTradingAgentIdentity(
				configuration.value.productId,
				this.name,
			);
			if (identityAdmission.status === "REJECTED") {
				return { ok: false, error: { code: identityAdmission.reasonCode } };
			}
		}

		if (
			configuration.value.executionMode === "live" &&
			!resolveCoinbaseSettings(this.env).ok
		) {
			return { ok: false, error: { code: "LIVE_EXECUTION_UNAVAILABLE" } };
		}

		const deferred = deferredPaper(configuration.value);
		if (this.capitalLocked(deferred)) return { ok: false, error: { code: "INVALID_STATE" } };
		if (
			this.state.schedule !== null &&
			this.state.schedule.intervalSeconds !==
				configuration.value.intervalSeconds
		) {
			await this.cancelSchedule(this.state.schedule.id);
			if (this.capitalLocked(deferred)) return { ok: false, error: { code: "INVALID_STATE" } };
		}

		const continuity = resolveLiveStartContinuity(
			this.state,
			configuration.value,
		);

		const session = createTradingMachineSession({
			agentId: this.name,
			strategyIds: configuration.value.strategyIds,
			maxMarketStalenessMs: configuration.value.maxMarketStalenessMs,
			lastDecisionCandleClosedAt: continuity.lastDecisionCandleClosedAt,
		});
		session.send({ type: "START_REQUESTED", permissions });
		const machine = session.record;
		session.stop();

		// En mono, START réensemence le solde. À livre intact, conserver la session.
		const previous = this.state.configuration;
		const replacesCapital = configuration.value.executionMode === "paper" && (
			portfolio !== null || (previous !== null && (
				previous.executionMode !== "paper" ||
				previous.productId !== configuration.value.productId ||
				previous.initialCapital !== configuration.value.initialCapital ||
				this.state.portfolio.cash !== continuity.portfolio.cash ||
				this.state.portfolio.positionQuantity !== 0
			))
		);
		this.applyCapitalState({
			...INITIAL_AGENT_STATE,
			...continuity,
			configuration: configuration.value,
			machine,
			enabled: machineIsEnabled(machine.value),
			schedule:
				this.state.schedule?.intervalSeconds ===
				configuration.value.intervalSeconds
					? this.state.schedule
					: null,
			updatedAt: Date.now(),
		}, replacesCapital);
		this.retireDurablePaperBook();

		await this.runCurrent(false);
		return { ok: true, state: this.stateSnapshot() };
	}

	async preflightLive(
		configurationInput: unknown,
		permissions: ControlPermissions,
	): Promise<LivePreflightCommandResult> {
		const startedAt = Date.now();
		if (!permissions.canControl) {
			return { ok: false, error: { code: "CONTROL_PERMISSION_REQUIRED" } };
		}
		this.ensureTradingPersistenceSchema();
		const configuration = parseAgentConfiguration(configurationInput);
		if (!configuration.ok || configuration.value.executionMode !== "live") {
			return { ok: false, error: { code: "INVALID_CONFIGURATION" } };
		}
		const admission = admitAgentConfiguration(configuration.value);
		if (admission.status === "REJECTED") {
			return { ok: false, error: { code: admission.reasonCode } };
		}
		const identityAdmission = assessLiveTradingAgentIdentity(
			configuration.value.productId,
			this.name,
		);
		if (identityAdmission.status === "REJECTED") {
			return { ok: false, error: { code: identityAdmission.reasonCode } };
		}
		const protections = this.loadKnownProtectiveOrderIds();
		if (!protections.ok) {
			return { ok: false, error: { code: "PREFLIGHT_UNAVAILABLE" } };
		}
		const report = await preflightCoinbaseLive(
			this.env,
			configuration.value.productId,
			protections.value,
		);
		emitTradingTelemetry(this.env.TRADING_TELEMETRY, {
			schemaVersion: 3,
			type: "preflight.completed",
			timestamp: Date.now(),
			agentId: this.name,
			productId: configuration.value.productId,
			executionMode: "live",
			phase: "preflight",
			outcome: report.assessment.status,
			errorCode:
				report.assessment.status === "REJECTED"
					? report.assessment.reasonCode
					: null,
			brokerRejectionCode: null,
			latencyMs: Math.max(0, Date.now() - startedAt),
			dailyPnl: null,
			accountEquity: null,
			positionQuantity: null,
			otherExposureNotional: null,
			valuationQuality: "not_applicable",
			valuationPriceSource: "NONE",
			valuationPrice: null,
			valuationObservedAt: null,
			valuationAgeMs: null,
			consolidatedExposureNotional: null,
			exposureQuality: "not_applicable",
			executionObserved: false,
			openOrderCount: report.openOrderCount,
		});
		return report.assessment.status === "APPROVED"
			? { ok: true, report }
			: {
					ok: false,
					error: { code: report.assessment.reasonCode },
					report,
				};
	}

	async stopAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		if (this.passiveEnabled) {
			if (!permissions.canControl) return { ok: false, error: { code: "CONTROL_PERMISSION_REQUIRED" } };
			this.passiveStore.cancel("STOP_REQUESTED");
			this.recoverPassiveBooks();
		}
		if (this.state.portfolioSession !== null) {
			return this.stopPortfolioAgent(permissions);
		}
		return this.control({ type: "STOP_REQUESTED", permissions });
	}

	async killAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		if (this.passiveEnabled) {
			if (!permissions.canControl) return { ok: false, error: { code: "CONTROL_PERMISSION_REQUIRED" } };
			this.passiveStore.cancel("KILL_SWITCH_ENGAGED");
			this.recoverPassiveBooks();
		}
		if (this.state.portfolioSession !== null) {
			return this.killPortfolioAgent(permissions);
		}
		return this.control({
			type: "KILL_SWITCH_ENGAGED",
			permissions,
			controlId: crypto.randomUUID(),
		});
	}

	async resetAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		this.ensureTradingPersistenceSchema();
		if (this.passiveEnabled && this.passiveStore.blocked()) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (this.state.portfolioSession !== null) {
			return this.resetPortfolioAgent(permissions);
		}
		if (this.state.machine === null || this.state.configuration === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		const session = createTradingMachineSession(
			{
				agentId: this.name,
				strategyIds: this.state.configuration.strategyIds,
				maxMarketStalenessMs: this.state.configuration.maxMarketStalenessMs,
			},
			this.state.machine,
		);
		session.send({ type: "RESET", permissions });
		const machine = session.record;
		session.stop();
		await this.persistMachine(machine);
		return { ok: true, state: this.stateSnapshot() };
	}

	async runNow(): Promise<AgentCommandResult> {
		this.ensureTradingPersistenceSchema();
		if (this.state.portfolioRestoreError !== null) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (this.state.portfolioSession !== null) {
			await this.runPortfolio(true);
			return { ok: true, state: this.stateSnapshot() };
		}
		if (this.state.configuration === null || this.state.machine === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		await this.runCurrent(true);
		return { ok: true, state: this.stateSnapshot() };
	}

	async scheduledTick(): Promise<void> {
		this.ensureTradingPersistenceSchema();
		if (this.state.portfolioRestoreError !== null) return;
		if (this.state.portfolioSession !== null) {
			await this.runPortfolio(true, null, true);
			return;
		}
		await this.recoverPendingPerpOrders();
		if (!this.state.enabled) return;
		await this.runCurrent(true);
	}

	/**
	 * Alarme ponctuelle de retry marché (models/market-retry-schedule.md §3) :
	 * reprend uniquement un cycle en attente (`triggerAlarm = false`), jamais
	 * un nouveau cycle, et uniquement pour le produit ciblé. Un réveil antérieur
	 * à l'échéance persistée se réarme (amendement 2026-10-07). Une alarme
	 * orpheline est un no-op.
	 */
	async retryTick(payload?: MarketRetryWakePayload): Promise<void> {
		this.ensureTradingPersistenceSchema();
		if (this.state.portfolioRestoreError !== null) return;
		const targetProductId = (payload?.productId ?? null) as ProductId | null;
		const wake = resolveRetryWake({
			now: Date.now(),
			persistedNextRetryAt: this.pendingMarketRetryAt(targetProductId),
			payload,
		});
		if (wake.kind === "drop") return;
		if (wake.kind === "rearm") {
			await this.schedule(new Date(wake.at), "retryTick", wake.payload, {
				idempotent: true,
			});
			return;
		}
		if (this.state.portfolioSession !== null) {
			// Alarme sans produit (instance mono-produit avant passage en
			// portefeuille) : n'exécute aucun produit (invariant 8).
			if (wake.productId === null) return;
			await this.runPortfolio(false, wake.productId as ProductId);
			return;
		}
		if (!this.state.enabled) return;
		await this.runCurrent(false);
	}

	/** Échéance `artifacts.marketRetry.nextRetryAt` du cycle en attente, sinon nulle. */
	private pendingMarketRetryAt(productId: ProductId | null): number | null {
		const session = this.state.portfolioSession;
		const machine =
			session === null
				? this.state.machine
				: productId === null
					? null
					: (session.products[productId]?.machine ?? null);
		if (machine === null || machine === undefined) return null;
		if (machine.value !== "retryingMarketData") return null;
		const cycleId = machine.context.cycleId;
		if (cycleId === null) return null;
		const artifacts =
			session === null || productId === null
				? this.loadArtifacts(cycleId)
				: this.loadArtifacts(cycleId, productId);
		return artifacts?.marketRetry?.nextRetryAt ?? null;
	}

	private async scheduleMarketRetry(
		at: number,
		attempt: number,
		productId: ProductId | null,
	): Promise<void> {
		const payload: MarketRetryWakePayload = {
			productId,
			attempt,
			nextRetryAt: at,
			rearm: 0,
		};
		await this.schedule(new Date(at), "retryTick", payload, {
			idempotent: true,
		});
	}

	/**
	 * Contrat `/state` (dao #34) : état figé plus hiérarchie portefeuille
	 * projetée à la lecture par le même seam pur que `/portfolio` (ST5).
	 */
	private stateSnapshot(): AgentStateSnapshot {
		const asOf = Date.now();
		return toAgentStateSnapshot(
			this.state,
			projectPortfolioSessionSummary(this.state.portfolioSession, asOf),
			asOf,
		);
	}

	getAgentState(): AgentStateSnapshot {
		return this.stateSnapshot();
	}

	// Même horloge que projectDashboardPnlHistory, avant chaque LIMIT. Ne
	// matérialiser que les clés de tri, jamais les gros instantanés de marché.
	// Le k-ième déclenchement borne le top k car triggered_at <= effective_at.
	// Seul un fill différé peut remonter au classement, et jamais au-delà
	// de completed_at. Écarter les autres lignes avant de décoder leur JSON.
	// CASE protège json_extract ; le modèle refuse les artefacts invalides.
	private static readonly cycleClockSql = `
      WITH bounds AS (
        SELECT COALESCE((SELECT triggered_at FROM dodash_cycles
          ORDER BY triggered_at DESC LIMIT 1 OFFSET ?), 0) AS recent_floor,
          COALESCE((SELECT triggered_at FROM dodash_cycles WHERE outcome='ORDER_CONFIRMED'
          ORDER BY triggered_at DESC LIMIT 1 OFFSET ?), 0) AS confirmed_floor
      ), eligible AS (
        SELECT cycle_id FROM dodash_cycles WHERE triggered_at >= (SELECT recent_floor FROM bounds)
        UNION
        SELECT cycle_id FROM dodash_cycles WHERE outcome='ORDER_CONFIRMED'
          AND (triggered_at >= (SELECT confirmed_floor FROM bounds)
            OR completed_at >= (SELECT min(recent_floor,confirmed_floor) FROM bounds))
      ), clocks AS MATERIALIZED (
        SELECT cycle_id, triggered_at, completed_at, outcome,
          CASE WHEN json_valid(artifacts_json) THEN
            CASE json_extract(artifacts_json, '$.passiveExecution')
              WHEN 'NEXT_PRIMARY_CLOSE' THEN 'NEXT_PRIMARY_CLOSE'
              WHEN 'IMMEDIATE' THEN 'IMMEDIATE'
            END
          END AS passive_execution,
          CASE WHEN outcome = 'ORDER_CONFIRMED' AND json_valid(artifacts_json) THEN
            CASE WHEN json_extract(artifacts_json, '$.order.type') = 'LIMIT'
                  AND json_type(artifacts_json, '$.execution.fill.executedAt') IN ('integer', 'real')
              THEN json_extract(artifacts_json, '$.execution.fill.executedAt') END
          END AS fill_at
        FROM eligible JOIN dodash_cycles USING (cycle_id)
      ), settled AS (
        SELECT cycle_id, triggered_at, outcome, passive_execution,
          CASE WHEN passive_execution = 'NEXT_PRIMARY_CLOSE'
                AND fill_at = CAST(fill_at AS INTEGER)
                AND fill_at BETWEEN triggered_at + 1 AND MIN(completed_at, 9007199254740991)
            THEN fill_at END AS executed_at
        FROM clocks
      ), timed AS (
        SELECT *, COALESCE(executed_at, triggered_at) AS effective_at FROM settled
      )`;

	listRecentCycles(limit = 50): readonly Record<string, unknown>[] {
		this.ensureTradingPersistenceSchema();
		const boundedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
		return this.ctx.storage.sql.exec(`${TradingAgent.cycleClockSql}
      SELECT c.cycle_id, c.triggered_at, c.completed_at, c.phase, c.outcome,
             c.error_json, c.product_id, c.updated_at, t.passive_execution, t.executed_at
      FROM timed t JOIN dodash_cycles c USING (cycle_id)
      ORDER BY t.effective_at DESC, t.triggered_at DESC, t.cycle_id DESC
      LIMIT ?`, boundedLimit - 1, boundedLimit - 1, boundedLimit).toArray().map(({ passive_execution, executed_at, ...row }) => ({
			...row,
			...(passive_execution === null ? {} : { passive_execution }),
			...(executed_at === null ? {} : { executed_at }),
		}));
	}

	/**
	 * Projection PnL/équité lecture-seule (dao #26) : deux lectures SQL
	 * locales bornées, aucun appel réseau sortant, aucun calcul UI.
	 * Source normative : models/dashboard-pnl-history.md §3-§4.
	 */
	getPnlHistory(
		limit: number = DASHBOARD_PNL_HISTORY_DEFAULT_LIMIT,
	): DashboardPnlHistoryResult {
		this.ensureTradingPersistenceSchema();
		const boundedLimit = Math.max(
			1,
			Math.min(DASHBOARD_PNL_HISTORY_MAX_CYCLES, Math.trunc(limit)),
		);
		const confirmedBudget = Math.max(1, Math.floor(boundedLimit * 0.5));
		const cycles = this.ctx.storage.sql.exec<{
			cycle_id: string;
			triggered_at: number;
			completed_at: number | null;
			outcome: string;
			artifacts_json: string;
			product_id: string | null;
		}>(`${TradingAgent.cycleClockSql}, confirmed AS (
        SELECT * FROM timed WHERE outcome = 'ORDER_CONFIRMED'
        ORDER BY effective_at DESC, triggered_at DESC, cycle_id DESC LIMIT ?
      ), recent AS (
        SELECT * FROM timed
        ORDER BY effective_at DESC, triggered_at DESC, cycle_id DESC LIMIT ?
      ), candidates AS (
        SELECT * FROM confirmed UNION SELECT * FROM recent
      )
      SELECT c.cycle_id, c.triggered_at, c.completed_at, c.outcome, c.artifacts_json, c.product_id
      FROM candidates t JOIN dodash_cycles c USING (cycle_id)
      ORDER BY (t.outcome = 'ORDER_CONFIRMED') DESC, t.effective_at DESC, t.triggered_at DESC, t.cycle_id DESC
      LIMIT ?`, boundedLimit - 1, confirmedBudget - 1, confirmedBudget, boundedLimit, boundedLimit).toArray();
		const cycleIds = cycles.map((row) => row.cycle_id);
		const orders =
			cycleIds.length === 0
				? []
				: (
						this.ctx.storage.sql
							.exec(
								`SELECT client_order_id, cycle_id, product_id, status, execution_json
               FROM dodash_orders
               WHERE cycle_id IN (${cycleIds.map(() => "?").join(", ")})
               ORDER BY client_order_id ASC`,
								...cycleIds,
							)
							.toArray() as readonly Record<string, string | number | null>[]
					).map(
						(row): DashboardPnlOrderRow => ({
							productId: row.product_id as string | null,
							clientOrderId: row.client_order_id as string,
							cycleId: row.cycle_id as string,
							status: row.status as string,
							executionJson:
								row.execution_json === null
									? null
									: (row.execution_json as string),
						}),
					);
		return projectDashboardPnlHistory(
			cycles.map((row) => ({
				cycleId: row.cycle_id,
				triggeredAt: row.triggered_at,
				completedAt: row.completed_at,
				outcome: row.outcome,
				artifactsJson: row.artifacts_json,
				productId: row.product_id ?? null,
			})),
			orders,
			boundedLimit,
		);
	}

	/**
	 * Projection portefeuille lecture-seule (dao #32, convergée sur le
	 * contrat `/state` par #34) : lecture en mémoire de l'instantané
	 * `portfolioSession`, aucun SQL ni appel réseau sortant, même seam pur
	 * que `/state` — chiffres identiques par construction (ST5).
	 * Source normative : models/dashboard-portfolio-summary.md §3-§4 et
	 * models/state-portfolio-contract.md §2.
	 */
	getPortfolioSummary(asOf = Date.now()): DashboardPortfolioSummaryResult {
		return projectPortfolioSessionSummary(this.state.portfolioSession, asOf);
	}

	private async control(event: TradingCycleEvent): Promise<AgentCommandResult> {
		const startedAt = Date.now();
		this.ensureTradingPersistenceSchema();
		if (this.state.machine === null || this.state.configuration === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		const running = this.activeCycles?.get("single");
		const session = running?.session ?? createTradingMachineSession(
			{
				agentId: this.name,
				strategyIds: this.state.configuration.strategyIds,
				maxMarketStalenessMs: this.state.configuration.maxMarketStalenessMs,
			},
			this.state.machine,
		);
		const resumeCycleId =
			session.phase === "waiting" ||
			session.phase === "scheduling" ||
			session.phase === "stopped"
				? null
				: session.context.cycleId;
		session.send(event);
		const machine = session.record;
		if (running === undefined) session.stop();
		await this.persistMachine(machine);
		if (running !== undefined) await running.completion;
		await this.runCurrent(false, resumeCycleId);
		const controlEvent: TradingTelemetryEvent = {
			schemaVersion: 3,
			type: "control.completed",
			timestamp: Date.now(),
			agentId: this.name,
			productId: this.state.configuration.productId,
			executionMode: this.state.configuration.executionMode,
			phase: this.state.machine?.value ?? machine.value,
			outcome: this.state.machine?.context.outcome ?? machine.context.outcome,
			errorCode:
				this.state.machine?.context.lastError?.code ??
				machine.context.lastError?.code ??
				null,
			brokerRejectionCode: brokerRejectionCodeOf(
				this.state.machine?.context.lastError ?? machine.context.lastError,
			),
			latencyMs: Math.max(0, Date.now() - startedAt),
			dailyPnl: this.state.dailyPnl,
			accountEquity: null,
			positionQuantity: this.state.portfolio.positionQuantity,
			otherExposureNotional: null,
			valuationQuality: "not_applicable",
			valuationPriceSource: "NONE",
			valuationPrice: null,
			valuationObservedAt: null,
			valuationAgeMs: null,
			consolidatedExposureNotional: null,
			exposureQuality: "not_applicable",
			executionObserved: false,
			openOrderCount: null,
		};
		emitTradingTelemetry(this.env.TRADING_TELEMETRY, controlEvent);
		this.emitOperatorSideEffects("control", controlEvent);
		return { ok: true, state: this.stateSnapshot() };
	}

	private async runCurrent(
		triggerAlarm: boolean,
		resumeCycleIdOverride?: string | null,
	): Promise<void> {
		return this.runExclusiveCycle("single", (active) =>
			this.runCurrentCycle(triggerAlarm, active, resumeCycleIdOverride),
		);
	}

	private async runCurrentCycle(
		triggerAlarm: boolean,
		active: ActiveTradingCycle,
		resumeCycleIdOverride?: string | null,
	): Promise<void> {
		const startedAt = Date.now();
		if (this.passiveEnabled) this.syncPassiveBook();
		const configuration = this.state.configuration;
		const machine = this.state.machine;
		if (configuration === null || machine === null) return;

		const wake = planCycleWake(machine.value, triggerAlarm);

		const identity = resolveCycleInvocation(
			machine,
			triggerAlarm,
			Date.now(),
			crypto.randomUUID(),
			resumeCycleIdOverride,
		);
		const artifacts =
			identity.loadCycleId === null
				? null
				: this.loadArtifacts(identity.loadCycleId);
		// models/daily-risk.md §3 : équité marquée paper = valorisation datée sur
		// le dernier mark accepté ; jamais averagePrice.
		const dailyRiskAtStart = resolveCycleDailyRiskStart(
			configuration.executionMode,
			this.state.dailyRiskWindow ?? null,
			this.state.dailyPnl,
			identity.triggeredAt,
			paperValuationFor(
				configuration.executionMode,
				this.state.portfolio,
				this.state.lastPaperMark,
				identity.triggeredAt,
			),
		);
		active.session?.stop();
		const session = createTradingMachineSession({
			agentId: this.name,
			strategyIds: configuration.strategyIds,
			maxMarketStalenessMs: configuration.maxMarketStalenessMs,
		}, machine);
		active.session = session;
		const completed = await runTradingCycle({
			session,
			agentId: this.name,
			configuration,
			machine,
			artifacts,
			previousIndicators: this.state.previousIndicators,
			portfolio: this.state.portfolio,
			dailyPnl: dailyRiskAtStart.dailyPnl,
			dailyRiskWindow: dailyRiskAtStart.window,
			lastTradeAt: this.state.lastTradeAt,
			triggeredAt: identity.triggeredAt,
			cycleId: identity.cycleId,
			triggerAlarm: wake.triggerAlarm,
			effects: this.createEffects(configuration, identity),
		});
		// En paper, seul PERSIST_SUCCEEDED valide le solde de l’ordre.
		const result = {
			...completed,
			machine: session.record,
			portfolio: configuration.executionMode === "paper"
				? this.state.portfolio
				: completed.portfolio,
		};

		const acceptedPaperMark: PaperValuationMark | null =
			configuration.executionMode === "paper"
				? acceptPaperValuationMark(
						result.artifacts?.market?.valuationMark,
						this.state.lastPaperMark,
					)
				: null;
		const riskAt = deferredPaper(configuration) ? Date.now() : identity.triggeredAt;
		const dailyRisk = resolveCycleDailyRiskCompletion(
			configuration.executionMode,
			result.dailyRiskWindow,
			result.dailyPnl,
			riskAt,
			paperValuationFor(
				configuration.executionMode,
				result.portfolio,
				acceptedPaperMark,
				riskAt,
			),
		);
		const executed =
			result.artifacts?.execution !== undefined &&
			(configuration.executionMode !== "paper" ||
				this.state.lastTradeAt === result.artifacts.triggeredAt);
		const lastCycle = this.toCycleSummary(result.artifacts, result.machine);
		this.setState({
			...this.state,
			machine: result.machine,
			enabled: machineIsEnabled(result.machine.value),
			portfolio: result.portfolio,
			lastPaperMark: acceptedPaperMark,
			dailyRiskWindow: dailyRisk.window,
			dailyPnl: dailyRisk.dailyPnl,
			lastTradeAt: executed
				? (result.artifacts?.triggeredAt ?? this.state.lastTradeAt)
				: this.state.lastTradeAt,
			previousIndicators: result.previousIndicators,
			lastCycle: lastCycle ?? this.state.lastCycle,
			updatedAt: Date.now(),
		});

		if (result.artifacts !== null) {
			const eventAt = Date.now();
			const projectedValuation =
				configuration.executionMode === "paper"
					? projectPaperValuation({
							cash: result.portfolio.cash,
							positionQuantity: result.portfolio.positionQuantity,
							mark: acceptedPaperMark,
							asOf: eventAt,
						})
					: null;
			const paperValuation =
				projectedValuation?.ok === true ? projectedValuation.value : null;
			const exposureNotional =
				configuration.executionMode === "paper"
					? (paperValuation?.exposureNotional ?? null)
					: null;
			const cycleEvent: TradingTelemetryEvent = {
				schemaVersion: 4,
				...(configuration.passiveExecution && { passiveExecution: configuration.passiveExecution }),
				...projectDecisionAdmission(result.machine.context),
				type: "cycle.completed",
				timestamp: eventAt,
				agentId: this.name,
				productId: configuration.productId,
				executionMode: configuration.executionMode,
				phase: result.machine.value,
				outcome: result.machine.context.outcome,
				errorCode: result.machine.context.lastError?.code ?? null,
				brokerRejectionCode: brokerRejectionCodeOf(
					result.machine.context.lastError,
				),
				latencyMs: Math.max(0, Date.now() - startedAt),
				dailyPnl: dailyRisk.dailyPnl,
				accountEquity:
					configuration.executionMode === "paper"
						? (paperValuation?.equity ?? null)
						: result.accountEquity,
				positionQuantity: result.portfolio.positionQuantity,
				otherExposureNotional:
					configuration.executionMode === "paper"
						? null
						: result.otherExposureNotional,
				valuationQuality:
					paperValuation?.quality ??
					(configuration.executionMode === "paper"
						? "unavailable"
						: "not_applicable"),
				valuationPriceSource: paperValuation?.markSource ?? "NONE",
				valuationPrice: paperValuation?.markPrice ?? null,
				valuationObservedAt: paperValuation?.candleClosedAt ?? null,
				valuationAgeMs: paperValuation?.ageMs ?? null,
				consolidatedExposureNotional: exposureNotional,
				exposureQuality:
					paperValuation?.exposureQuality ??
					(configuration.executionMode === "paper"
						? "unavailable"
						: "not_applicable"),
				executionObserved: executed && (!deferredPaper(configuration) || result.machine.context.outcome === "ORDER_CONFIRMED"),
				openOrderCount: null,
			};
			emitTradingTelemetry(this.env.TRADING_TELEMETRY, cycleEvent);
			this.emitOperatorSideEffects("cycle", cycleEvent);

			if (result.machine.context.outcome !== "RUNNING") {
				const missed = resolveMissedDecision({
					triggeredAt: identity.triggeredAt,
					completedAt: Date.now(),
					timeframeMs: TIMEFRAME_MILLISECONDS[configuration.timeframe],
					maxMarketStalenessMs: configuration.maxMarketStalenessMs,
					lastDecisionCandleClosedAt:
						result.machine.context.lastDecisionCandleClosedAt,
					lastMissedDecisionCandleClosedAt:
						this.state.lastMissedDecisionCandleClosedAt ?? null,
				});
				if (missed.missed) {
					this.setState({
						...this.state,
						lastMissedDecisionCandleClosedAt: missed.decisionCandleClosedAt,
						updatedAt: Date.now(),
					});
					this.emitMissedDecision(
						configuration,
						cycleEvent,
						missed.decisionCandleClosedAt,
					);
				}
			}
		}

		if (!machineIsEnabled(result.machine.value)) {
			await this.removeIntervalSchedule();
		}
		if (shouldStartPendingCycle(wake, this.state.machine?.value ?? null)) {
			await this.runCurrentCycle(true, active);
		}
	}

	/**
	 * Démarrage du portefeuille (models/multi-product-portfolio.md §9.1,
	 * §9.6) : configuration figée modifiable uniquement à l'état quiescent ;
	 * chaque créneau est admis individuellement par les admissions
	 * existantes — un seul refus ⇒ démarrage refusé (C4/INV-P7 : le
	 * multi-produits hors paper reste rejeté fail-closed) ; l'orchestrateur
	 * du §5 doit être `running` après PORTFOLIO_STARTED, sinon refus (C3).
	 */
	private async startPortfolioAgent(
		configurationInput: unknown,
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		const parsed = parseMultiProductAgentConfiguration(configurationInput);
		if (!parsed.ok) {
			return {
				ok: false,
				error: {
					code:
						parsed.error.code === "MULTI_PRODUCT_LIVE_UNSUPPORTED"
							? "MULTI_PRODUCT_LIVE_UNSUPPORTED"
							: "INVALID_CONFIGURATION",
				},
			};
		}
		const multi = parsed.value;
		// C4/INV-P7 : défense en profondeur — la configuration est déjà
		// paper-only au parse ; la porte runtime ne lève jamais la porte.
		if (multi.executionMode !== "paper") {
			return { ok: false, error: { code: "MULTI_PRODUCT_LIVE_UNSUPPORTED" } };
		}
		if (multi.portfolioRisk === undefined) {
			return { ok: false, error: { code: "INVALID_CONFIGURATION" } };
		}
		const previous = this.state.portfolioSession;
		const restoreBlocked = this.state.portfolioRestoreError !== null;
		if (
			(!restoreBlocked &&
				previous !== null &&
				portfolioIsEnabled(previous)) ||
			(this.state.machine !== null &&
				machineIsEnabled(this.state.machine.value))
		) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		// §9.6 : admission individuelle de chaque créneau par les admissions
		// existantes (politiques figées) ; une seule admission refusée ⇒
		// démarrage refusé.
		for (const slot of multi.products) {
			const projected = projectProductSlotConfiguration(multi, slot.productId);
			if (!projected.ok) {
				return { ok: false, error: { code: "INVALID_CONFIGURATION" } };
			}
			const admission = admitAgentConfiguration(projected.value);
			if (admission.status === "REJECTED") {
				return { ok: false, error: { code: admission.reasonCode } };
			}
		}
		const requestedIds = multi.products.map((slot) => slot.productId);
		const memorySession =
			previous !== null && resolveRestoredPortfolioSession(previous).ok
				? previous
				: null;
		// Session mémoire illisible : la copie durable encore valide porte
		// le watermark de décision, pas seulement le book comptable.
		const sourceSession =
			memorySession ??
			(this.state.paperBookUnlocked === true
				? null
				: this.readDurablePaperSession());
		const durableLoad =
			sourceSession === null
				? this.loadDurablePaperBook()
				: ({ status: "missing" } as const);
		if (durableLoad.status === "unreadable") {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (
			previous !== null &&
			sourceSession === null &&
			durableLoad.status === "missing"
		) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		const durableBook = durableLoad.status === "ready" ? durableLoad.book : null;
		const sameProducts =
			sourceSession !== null &&
			samePortfolioProductIds(
				[...portfolioProductIds(sourceSession)],
				requestedIds,
			);
		if (
			sourceSession !== null &&
			!sameProducts &&
			this.state.paperBookUnlocked !== true
		) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (
			durableBook !== null &&
			!samePortfolioProductIds(
				durableBook.products.map((position) => position.productId),
				requestedIds,
			) &&
			this.state.paperBookUnlocked !== true
		) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (sameProducts && sourceSession !== null) {
			const carried = applyPaperBookCommand(
				projectDurablePaperBook(sourceSession),
				{ type: "START" },
			);
			if (!carried.ok || carried.audit !== null) {
				return { ok: false, error: { code: "INVALID_STATE" } };
			}
		}
		const deferred = deferredPaper(multi);
		if (this.capitalLocked(deferred, sourceSession) ||
			(deferred && durableBook?.products.some((p) => p.positionQuantity !== 0))) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		if (this.state.schedule !== null) {
			await this.cancelSchedule(this.state.schedule.id);
			if (this.capitalLocked(deferred, sourceSession)) return { ok: false, error: { code: "INVALID_STATE" } };
		}

		const portfolioSession = createPortfolioMachineSession({
			products: multi.products.map((slot) => slot.productId),
			limits: multi.portfolioRisk,
		});
		portfolioSession.send({ type: "PORTFOLIO_STARTED" });
		const portfolioRecord = portfolioSession.record;
		portfolioSession.stop();
		// Fail-closed (C3) : un orchestrateur non `running` n'amorce jamais.
		if (portfolioRecord.value !== "running") {
			return { ok: false, error: { code: "INVALID_CONFIGURATION" } };
		}

		const products: Record<string, PortfolioProductRuntime> = {};
		for (const slot of multi.products) {
			const previousProduct = sameProducts
				? sourceSession?.products[slot.productId]
				: undefined;
			const productSession = createTradingMachineSession({
				agentId: this.name,
				strategyIds: multi.strategyIds,
				maxMarketStalenessMs: multi.maxMarketStalenessMs,
				...(previousProduct === undefined
					? {}
					: {
							lastDecisionCandleClosedAt:
								previousProduct.machine.context.lastDecisionCandleClosedAt,
						}),
			});
			productSession.send({ type: "START_REQUESTED", permissions });
			const machine = productSession.record;
			productSession.stop();
			const seeded = initialProductRuntime(machine, multi.initialCapital);
			const durablePosition = durableBook?.products.find(
				(position) => position.productId === slot.productId,
			);
			products[slot.productId] =
				previousProduct !== undefined
					? carryPaperProductRuntime(previousProduct, machine)
					: durablePosition !== undefined
						? overlayDurablePaperPosition(seeded, durablePosition)
						: seeded;
		}

		// Un livre restauré (même depuis ses seules positions SQL) n'est pas remplacé.
		const replacesCapital = !sameProducts && durableBook === null &&
			(sourceSession !== null || this.state.configuration !== null);
		this.applyCapitalState({
			...this.state,
			configuration: null,
			machine: null,
			enabled: true,
			schedule: null,
			portfolioSession: Object.freeze({
				configuration: multi,
				portfolio: portfolioRecord,
				products: Object.freeze(products),
			}),
			portfolioRestoreError: null,
			paperBookUnlocked: false,
			updatedAt: Date.now(),
		}, replacesCapital);

		await this.runPortfolio(false);
		return { ok: true, state: this.stateSnapshot() };
	}

	private async stopPortfolioAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		const session = this.state.portfolioSession;
		if (session === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		if (this.state.portfolioRestoreError !== null) {
			return { ok: true, state: this.stateSnapshot() };
		}
		for (const productId of portfolioProductIds(session)) {
			const product = session.products[productId];
			if (product === undefined || !machineIsEnabled(product.machine.value)) {
				continue;
			}
			this.controlProduct(session, productId, {
				type: "STOP_REQUESTED",
				permissions,
			});
		}
		await Promise.all(
			[...(this.activeCycles?.values() ?? [])].map((active) => active.completion),
		);
		await this.runPortfolio(false);
		return { ok: true, state: this.stateSnapshot() };
	}

	/**
	 * Kill portefeuille (§5, §9.5) : l'orchestrateur passe en `draining`
	 * (plus aucune admission consolidée), chaque produit actif draine son
	 * propre cycle ; le portefeuille atteint `halted` à la quiescence.
	 */
	private async killPortfolioAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		const session = this.state.portfolioSession;
		if (session === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		if (this.state.portfolioRestoreError !== null) {
			return { ok: true, state: this.stateSnapshot() };
		}
		this.persistPortfolio(
			sendPortfolioEvent(session.portfolio, {
				type: "KILL_SWITCH_ENGAGED",
				controlId: crypto.randomUUID(),
			}),
		);
		for (const productId of portfolioProductIds(session)) {
			const product = session.products[productId];
			if (product === undefined || !machineIsEnabled(product.machine.value)) {
				continue;
			}
			this.controlProduct(session, productId, {
				type: "KILL_SWITCH_ENGAGED",
				permissions,
				controlId: crypto.randomUUID(),
			});
		}
		await Promise.all(
			[...(this.activeCycles?.values() ?? [])].map((active) => active.completion),
		);
		await this.runPortfolio(false);
		return { ok: true, state: this.stateSnapshot() };
	}

	private async resetPortfolioAgent(
		permissions: ControlPermissions,
	): Promise<AgentCommandResult> {
		const session = this.state.portfolioSession;
		if (session === null) {
			return { ok: false, error: { code: "NOT_CONFIGURED" } };
		}
		if (!permissions.canControl) {
			return { ok: false, error: { code: "CONTROL_PERMISSION_REQUIRED" } };
		}
		if (portfolioIsEnabled(session) || (this.passiveEnabled && this.passiveStore.blocked())) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		const decision = applyPaperBookCommand(projectDurablePaperBook(session), {
			type: "RESET",
			explicit: true,
			initialCapital: session.configuration.initialCapital,
		});
		if (!decision.ok || decision.audit === null) {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		const products: Record<string, PortfolioProductRuntime> = {};
		for (const productId of portfolioProductIds(session)) {
			const fresh = createTradingMachineSession({
				agentId: this.name,
				strategyIds: session.configuration.strategyIds,
				maxMarketStalenessMs: session.configuration.maxMarketStalenessMs,
			});
			products[productId] = initialProductRuntime(
				fresh.record,
				session.configuration.initialCapital,
			);
			fresh.stop();
		}
		const limits = session.configuration.portfolioRisk ?? {
			maxGrossExposure: 1,
			maxDailyLoss: 1,
		};
		const orchestrator = createPortfolioMachineSession({
			products: [...portfolioProductIds(session)],
			limits,
		});
		orchestrator.send({ type: "PORTFOLIO_STARTED" });
		for (const productId of portfolioProductIds(session)) {
			orchestrator.send({ type: "PRODUCT_STOPPED", productId });
		}
		const portfolioRecord = orchestrator.record;
		orchestrator.stop();
		if (portfolioRecord.value !== "complete") {
			return { ok: false, error: { code: "INVALID_STATE" } };
		}
		this.applyCapitalState({
			...this.state,
			enabled: false,
			portfolioSession: Object.freeze({
				configuration: session.configuration,
				portfolio: portfolioRecord,
				products: Object.freeze(products),
			}),
			portfolioRestoreError: null,
			paperBookUnlocked: true,
			updatedAt: Date.now(),
		}, true);
		console.log(
			JSON.stringify({
				event: decision.audit.event,
				explicit: true,
				agentId: this.name,
				before: decision.audit.before,
				after: decision.audit.after,
			}),
		);
		try {
			this.appendPaperBookAudit(decision.audit);
		} catch (error) {
			console.error(
				"PAPER_BOOK_AUDIT_FAILED",
				error instanceof Error ? error.message : "unknown",
			);
		}
		return { ok: true, state: this.stateSnapshot() };
	}

	/** Événement de contrôle typé vers la machine d'un seul produit. */
	private controlProduct(
		session: PortfolioSessionState,
		productId: ProductId,
		event: TradingCycleEvent,
	): void {
		const product =
			this.state.portfolioSession?.products[productId] ?? session.products[productId];
		if (product === undefined) return;
		try {
			const running = this.activeCycles?.get(`product:${productId}`);
			const machine = running?.session ?? createTradingMachineSession(
				{
					agentId: this.name,
					strategyIds: session.configuration.strategyIds,
					maxMarketStalenessMs: session.configuration.maxMarketStalenessMs,
				},
				product.machine,
			);
			machine.send(event);
			const record = machine.record;
			if (running === undefined) machine.stop();
			this.persistProductMachine(productId, record);
		} catch (error) {
			console.error(
				"PRODUCT_CONTROL_UNRESTORABLE",
				error instanceof Error ? error.message : "unknown",
			);
		}
	}

	private persistPortfolio(portfolio: PersistedPortfolioMachine): void {
		const session = this.state.portfolioSession;
		if (session === null) return;
		this.setState({
			...this.state,
			portfolioSession: { ...session, portfolio },
			updatedAt: Date.now(),
		});
	}

	private persistProductMachine(
		productId: ProductId,
		machine: PersistedTradingMachine,
		settlement?: PaperSettlement,
	): void {
		const session = this.state.portfolioSession;
		if (session === null) return;
		const product = session.products[productId];
		if (product === undefined) return;
		const revision = settlement && this.passiveEnabled
			? { paperRevision: this.passiveStore.revision(productId) } : {};
		const products = {
			...session.products,
			[productId]: { ...product, machine, ...settlement, ...revision },
		};
		const next = { ...session, products: Object.freeze(products) };
		this.setState({
			...this.state,
			portfolioSession: next,
			enabled: portfolioIsEnabled(next),
			updatedAt: Date.now(),
		});
	}

	/**
	 * §9.4 : publication de l'exposition et du PnL quotidien d'un produit
	 * à l'orchestrateur du §5 depuis le dernier état persisté (au réveil
	 * et après chaque cycle produit).
	 */
	private productContribution(productId: ProductId, product: PortfolioProductRuntime): number {
		if (!this.passiveEnabled) return productGrossExposure(product.portfolio,
			product.lastPaperMark?.price ?? product.lastCycle?.marketPrice ?? null);
		const valuation = paperValuationFor("paper", product.portfolio, product.lastPaperMark, Date.now());
		const mark = valuation?.ok && valuation.value.quality === "fresh" ? valuation.value.markPrice : null;
		// Sans marque exploitable, aucune capacité pour une augmentation. La
		// garde consolidée continue à autoriser une réduction sans inversion.
		if (mark === null && product.portfolio.positionQuantity !== 0) return Number.MAX_VALUE;
		try {
			return this.passiveStore.contribution(productId, product.portfolio.positionQuantity, mark ?? Number.NaN);
		} catch (error) {
			if (mark === null) return Number.MAX_VALUE;
			throw error;
		}
	}

	private availableExposure(slot?: ProductId): number {
		if (slot === undefined) return Number.MAX_VALUE;
		const session = this.state.portfolioSession;
		if (!session?.configuration.portfolioRisk) throw new Error("PERSISTENCE_FAILURE");
		let total = 0;
		for (const id of portfolioProductIds(session)) {
			const product = session.products[id];
			if (!product) throw new Error("PERSISTENCE_FAILURE");
			total = Math.min(Number.MAX_VALUE, total + this.productContribution(id, product));
		}
		return session.configuration.portfolioRisk.maxGrossExposure - total;
	}

	private reportProductExposureFromState(productId: ProductId): void {
		const session = this.state.portfolioSession;
		if (session === null) return;
		const product = session.products[productId];
		if (product === undefined) return;
		this.persistPortfolio(
			sendPortfolioEvent(session.portfolio, {
				type: "PRODUCT_EXPOSURE_REPORTED",
				productId,
				grossExposure: this.productContribution(productId, product),
				dailyPnl: product.dailyPnl,
			}),
		);
	}

	/**
	 * Ordonnancement déterministe (INV-P4) : les créneaux sont parcourus
	 * dans l'ordre trié figé de la configuration ; l'arrêt ou l'échec d'un
	 * produit ne re-planifie jamais les autres (INV-P3). L'alarme partagée
	 * n'est retirée qu'à la quiescence du portefeuille entier.
	 */
	/**
	 * `onlyProductId` restreint un réveil de retry au produit ciblé
	 * (models/market-retry-schedule.md §3). `staggerProducts` (réveil de
	 * grille uniquement) décale les produits exécutés via
	 * planPortfolioProductStaggerMs (models/cycle-schedule.md §4).
	 */
	private async runPortfolio(
		triggerAlarm: boolean,
		onlyProductId: ProductId | null = null,
		staggerProducts = false,
	): Promise<void> {
		if (this.passiveEnabled && this.state.portfolioRestoreError === null) this.recoverPassiveBooks();
		const session = this.state.portfolioSession;
		if (session === null || this.state.portfolioRestoreError !== null) return;
		if (triggerAlarm) {
			const batchNow = Date.now();
			let rolledAny = false;
			const rolledProducts: Record<string, PortfolioProductRuntime> = {
				...session.products,
			};
			for (const productId of portfolioProductIds(session)) {
				const product = session.products[productId];
				if (product === undefined) continue;
				const rolled = resolveCycleDailyRiskStart(
					session.configuration.executionMode,
					product.dailyRiskWindow ?? null,
					product.dailyPnl,
					batchNow,
					paperValuationFor(
						session.configuration.executionMode,
						product.portfolio,
						product.lastPaperMark,
						batchNow,
					),
				);
				if (
					rolled.window !== (product.dailyRiskWindow ?? null) ||
					rolled.dailyPnl !== product.dailyPnl
				) {
					rolledProducts[productId] = Object.freeze({
						...product,
						dailyRiskWindow: rolled.window,
						dailyPnl: rolled.dailyPnl,
					});
					rolledAny = true;
				}
			}
			if (rolledAny) {
				const nextSession: PortfolioSessionState = {
					...session,
					products: Object.freeze(rolledProducts),
				};
				this.setState({
					...this.state,
					portfolioSession: nextSession,
					updatedAt: batchNow,
				});
			}
			for (const productId of portfolioProductIds(
				this.state.portfolioSession ?? session,
			)) {
				this.reportProductExposureFromState(productId);
			}
		}
		const productIds = orderProductsLeaderFirst(
			portfolioProductIds(session).filter(
				(productId) => onlyProductId === null || productId === onlyProductId,
			),
		);
		let executed = 0;
		for (const productId of productIds) {
			const candidate = this.state.portfolioSession?.products[productId];
			if (
				candidate === undefined ||
				!machineIsEnabled(candidate.machine.value)
			) {
				continue;
			}
			if (staggerProducts && executed > 0) {
				const delayMs = planPortfolioProductStaggerMs(executed);
				console.log(
					JSON.stringify({
						event: "portfolio_product_stagger",
						productId,
						executedBefore: executed,
						delayMs,
					}),
				);
				if (delayMs > 0) {
					await new Promise((resolve) => setTimeout(resolve, delayMs));
				}
			}
			// L'attente rend la main : relire l'état avant d'exécuter le produit.
			const current = this.state.portfolioSession;
			if (current === null) return;
			const product = current.products[productId];
			if (product === undefined || !machineIsEnabled(product.machine.value)) {
				continue;
			}
			executed += 1;
			await this.runProductCycle(current, productId, triggerAlarm);
		}
		const current = this.state.portfolioSession;
		if (current !== null && !portfolioIsEnabled(current)) {
			await this.removeIntervalSchedule();
		}
	}

	/** Cycle d'un seul produit : projection §9.2 de models/agent-runtime.md. */
	private async runProductCycle(
		session: PortfolioSessionState,
		productId: ProductId,
		triggerAlarm: boolean,
	): Promise<void> {
		return this.runExclusiveCycle(`product:${productId}`, (active) =>
			this.runProductCycleExecution(
				this.state.portfolioSession ?? session,
				productId,
				triggerAlarm,
				active,
			),
		);
	}

	private async runProductCycleExecution(
		session: PortfolioSessionState,
		productId: ProductId,
		triggerAlarm: boolean,
		active: ActiveTradingCycle,
	): Promise<void> {
		const startedAt = Date.now();
		const product = session.products[productId];
		if (product === undefined) return;
		const projected = projectProductSlotConfiguration(
			session.configuration,
			productId,
		);
		if (!projected.ok) {
			// Créneau restauré incohérent : refus fermé du produit (C3) sans
			// re-planifier les autres (INV-P3).
			const latest = this.state.portfolioSession;
			if (latest !== null) {
				this.persistPortfolio(
					sendPortfolioEvent(latest.portfolio, {
						type: "PRODUCT_FAILED",
						productId,
					}),
				);
			}
			return;
		}
		const configuration = projected.value;
		const wake = planCycleWake(product.machine.value, triggerAlarm);
		const identity = resolveCycleInvocation(
			product.machine,
			triggerAlarm,
			Date.now(),
			crypto.randomUUID(),
		);
		const artifacts =
			identity.loadCycleId === null
				? null
				: this.loadArtifacts(identity.loadCycleId, productId);
		// models/daily-risk.md §3 : équité marquée paper = valorisation datée sur
		// le dernier mark accepté du produit ; jamais averagePrice.
		const dailyRiskAtStart = resolveCycleDailyRiskStart(
			configuration.executionMode,
			product.dailyRiskWindow ?? null,
			product.dailyPnl,
			identity.triggeredAt,
			paperValuationFor(
				configuration.executionMode,
				product.portfolio,
				product.lastPaperMark,
				identity.triggeredAt,
			),
		);
		active.session?.stop();
		const machineSession = createTradingMachineSession({
			agentId: this.name,
			strategyIds: configuration.strategyIds,
			maxMarketStalenessMs: configuration.maxMarketStalenessMs,
		}, product.machine);
		active.session = machineSession;
		const leaderProductId = productId === "BTC-USD"
			? undefined
			: session.configuration.products.find((slot) => slot.productId === "BTC-USD")?.productId;
		const leaderSlot = leaderProductId === undefined
			? null
			: projectProductSlotConfiguration(session.configuration, leaderProductId);
		const leaderIndicators = selectPaperLeaderIndicators(
			leaderSlot?.ok && leaderSlot.value.timeframe === configuration.timeframe
				? session.products[leaderSlot.value.productId]
				: undefined,
			TIMEFRAME_MILLISECONDS[configuration.timeframe],
		);
		const completed = await runTradingCycle({
			session: machineSession,
			agentId: this.name,
			configuration,
			machine: product.machine,
			artifacts,
			previousIndicators: product.previousIndicators,
			leaderIndicators,
			portfolio: product.portfolio,
			dailyPnl: dailyRiskAtStart.dailyPnl,
			dailyRiskWindow: dailyRiskAtStart.window,
			lastTradeAt: product.lastTradeAt,
			triggeredAt: identity.triggeredAt,
			cycleId: identity.cycleId,
			triggerAlarm: wake.triggerAlarm,
			effects: this.createProductEffects(configuration, identity),
		});
		const settled = this.state.portfolioSession?.products[productId] ?? product;
		const result = {
			...completed,
			machine: machineSession.record,
			portfolio: settled.portfolio,
		};

		const lastPaperMark = acceptPaperValuationMark(
			result.artifacts?.market?.valuationMark,
			product.lastPaperMark,
		);
		const riskAt = deferredPaper(configuration) ? Date.now() : identity.triggeredAt;
		const dailyRisk = resolveCycleDailyRiskCompletion(
			configuration.executionMode,
			result.dailyRiskWindow,
			result.dailyPnl,
			riskAt,
			paperValuationFor(
				configuration.executionMode,
				result.portfolio,
				lastPaperMark,
				riskAt,
			),
		);
		const executed =
			result.artifacts?.execution !== undefined &&
			settled.lastTradeAt === result.artifacts.triggeredAt;
		const lastCycle = this.toCycleSummary(result.artifacts, result.machine);
		const missed =
			result.artifacts !== null && result.machine.context.outcome !== "RUNNING"
				? resolveMissedDecision({
						triggeredAt: identity.triggeredAt,
						completedAt: Date.now(),
						timeframeMs: TIMEFRAME_MILLISECONDS[configuration.timeframe],
						maxMarketStalenessMs: configuration.maxMarketStalenessMs,
						lastDecisionCandleClosedAt:
							result.machine.context.lastDecisionCandleClosedAt,
						lastMissedDecisionCandleClosedAt:
							product.lastMissedDecisionCandleClosedAt ?? null,
					})
				: null;
		const updated: PortfolioProductRuntime = Object.freeze({
			...settled,
			machine: result.machine,
			portfolio: result.portfolio,
			dailyRiskWindow: dailyRisk.window,
			dailyPnl: dailyRisk.dailyPnl,
			lastTradeAt: settled.lastTradeAt,
			lastPaperMark,
			previousIndicators: result.previousIndicators,
			lastCycle: lastCycle ?? product.lastCycle,
			lastMissedDecisionCandleClosedAt:
				missed?.missed === true
					? missed.decisionCandleClosedAt
					: (product.lastMissedDecisionCandleClosedAt ?? null),
		});
		const currentSession = this.state.portfolioSession;
		if (currentSession !== null) {
			const products = { ...currentSession.products, [productId]: updated };
			const next = { ...currentSession, products: Object.freeze(products) };
			this.setState({
				...this.state,
				portfolioSession: next,
				enabled: portfolioIsEnabled(next),
				updatedAt: Date.now(),
			});
		}

		// §9.4 : rapport d'exposition après le cycle produit.
		this.reportProductExposureFromState(productId);
		// §9.5 : l'état terminal du produit est publié à l'orchestrateur —
		// les autres produits ne sont jamais re-planifiés (INV-P3).
		const terminalEvent = portfolioEventForProductPhase(
			productId,
			result.machine.value,
		);
		if (terminalEvent !== null) {
			const latest = this.state.portfolioSession;
			if (latest !== null) {
				this.persistPortfolio(
					sendPortfolioEvent(latest.portfolio, terminalEvent),
				);
			}
		}

		if (result.artifacts !== null) {
			const eventAt = Date.now();
			const projectedValuation = projectPaperValuation({
				cash: result.portfolio.cash,
				positionQuantity: result.portfolio.positionQuantity,
				mark: lastPaperMark,
				asOf: eventAt,
			});
			const paperValuation = projectedValuation.ok
				? projectedValuation.value
				: null;
			const portfolioSummary = this.getPortfolioSummary(eventAt);
			const consolidatedExposure =
				portfolioSummary.ok && portfolioSummary.value.kind === "portfolio"
					? portfolioSummary.value.consolidated.grossExposure
					: null;
			const consolidatedExposureQuality =
				portfolioSummary.ok && portfolioSummary.value.kind === "portfolio"
					? portfolioSummary.value.consolidated.exposureQuality
					: "unavailable";
			const cycleEvent: TradingTelemetryEvent = {
				schemaVersion: 4,
				...(configuration.passiveExecution && { passiveExecution: configuration.passiveExecution }),
				...projectDecisionAdmission(result.machine.context),
				type: "cycle.completed",
				timestamp: eventAt,
				agentId: this.name,
				productId,
				executionMode: configuration.executionMode,
				phase: result.machine.value,
				outcome: result.machine.context.outcome,
				errorCode: result.machine.context.lastError?.code ?? null,
				brokerRejectionCode: brokerRejectionCodeOf(
					result.machine.context.lastError,
				),
				latencyMs: Math.max(0, Date.now() - startedAt),
				dailyPnl: dailyRisk.dailyPnl,
				accountEquity: paperValuation?.equity ?? null,
				positionQuantity: result.portfolio.positionQuantity,
				otherExposureNotional: null,
				valuationQuality: paperValuation?.quality ?? "unavailable",
				valuationPriceSource: paperValuation?.markSource ?? "NONE",
				valuationPrice: paperValuation?.markPrice ?? null,
				valuationObservedAt: paperValuation?.candleClosedAt ?? null,
				valuationAgeMs: paperValuation?.ageMs ?? null,
				consolidatedExposureNotional: consolidatedExposure,
				exposureQuality: consolidatedExposureQuality,
				executionObserved: executed && (!deferredPaper(configuration) || result.machine.context.outcome === "ORDER_CONFIRMED"),
				openOrderCount: null,
			};
			emitTradingTelemetry(this.env.TRADING_TELEMETRY, cycleEvent);
			this.emitOperatorSideEffects("cycle", cycleEvent);
			if (missed?.missed === true) {
				this.emitMissedDecision(
					configuration,
					cycleEvent,
					missed.decisionCandleClosedAt,
				);
			}
		}
		const latest = this.state.portfolioSession;
		if (
			latest !== null &&
			shouldStartPendingCycle(
				wake,
				latest.products[productId]?.machine.value ?? null,
			)
		) {
			await this.runProductCycleExecution(latest, productId, true, active);
		}
	}

	/**
	 * Effets d'un créneau (§9.2) : projection à l'identique de
	 * models/agent-runtime.md, avec le productId sur la persistance ; la
	 * couture d'admission consolidée (§9.3) est câblée sur l'orchestrateur
	 * du §5 — la garde décide, l'effet transporte (INV-P5).
	 */
	private createProductEffects(
		configuration: AgentConfiguration,
		identity: CycleInvocationIdentity,
	): TradingCycleEffects {
		const productId = configuration.productId;
		const base = createTradingCycleEffects({
			...this.passiveEffects(configuration, productId),
			configuration,
			env: this.env,
			agentName: this.name,
			onMarketDataFetched: (config, triggeredAt, snapshot) =>
				this.collectAiTrendShadow(config, triggeredAt, snapshot),
			ensureIntervalSchedule: (intervalSeconds) =>
				this.ensureIntervalSchedule(intervalSeconds),
			// INV-P3 : l'alarme partagée appartient au portefeuille — un
			// produit en cancellation ne la retire jamais (paper : rien à
			// liquider, le drain est porté par le portefeuille).
			removeIntervalSchedule: () => Promise.resolve(),
			scheduleRetry: (at, attempt) =>
				this.scheduleMarketRetry(at, attempt, productId),
			checkpoint: (artifacts) => this.checkpoint(artifacts, productId),
			persistMachine: async (nextMachine, settlement) =>
				this.persistProductMachine(productId, nextMachine, settlement),
			persistOrderIntent: (cycleId, intent) =>
				this.persistOrderIntent(cycleId, intent, productId),
			submitPaperOrder: (intent, marketPrice, portfolio, _at, _config, artifacts) =>
				this.submitPaperOrder(
					intent,
					marketPrice,
					portfolio,
					identity,
					configuration,
					productId,
					artifacts,
				),
			submitLiveOrder: (settings, intent, riskDecision, authorization) =>
				this.submitLiveOrder(settings, intent, riskDecision, authorization),
			submitPerpOrder: (settings, intent, riskDecision, marketPrice) =>
				this.submitPerpSignalOrder(settings, intent, riskDecision, marketPrice),
			reconcilePaperOrder: (intent) =>
				this.reconcilePaperOrder(intent, identity, productId),
			reconcileLiveOrder: (settings, intent, riskDecision, portfolio) =>
				this.reconcileLiveOrder(settings, intent, riskDecision, portfolio),
			reconcilePerpOrder: (settings, intent) =>
				this.reconcilePerpSignalOrder(settings, intent),
			persistCycle: (cycleArtifacts, nextMachine) =>
				this.persistCycle(cycleArtifacts, nextMachine, productId),
			loadKnownProtectiveOrderIds: () => this.loadKnownProtectiveOrderIds(),
			getKillContext: () => null,
			applyKilledAccount: () => undefined,
		});
		return {
			...base,
			cancelCurrentEffect: deferredPaper(configuration) ? base.cancelCurrentEffect : async () => ok(undefined),
			proposePortfolioRisk: async (
				proposedProductId,
				proposedGrossExposure,
				positionChange,
			) => {
				if (this.passiveEnabled && this.state.portfolioSession) {
					for (const id of portfolioProductIds(this.state.portfolioSession)) {
						this.reportProductExposureFromState(id);
					}
				}
				const current = this.state.portfolioSession;
				if (current === null) {
					return { approved: false, reasonCode: "UNKNOWN_PRODUCT" };
				}
				const proposal = proposePortfolioRisk(
					current.portfolio,
					proposedProductId,
					proposedGrossExposure,
					positionChange,
				);
				this.persistPortfolio(proposal.record);
				return proposal.decision;
			},
		};
	}

	private createEffects(
		configuration: AgentConfiguration,
		identity: CycleInvocationIdentity,
	): TradingCycleEffects {
		return createTradingCycleEffects({
			...this.passiveEffects(configuration),
			configuration,
			env: this.env,
			agentName: this.name,
			onMarketDataFetched: (config, triggeredAt, snapshot) =>
				this.collectAiTrendShadow(config, triggeredAt, snapshot),
			ensureIntervalSchedule: (intervalSeconds) =>
				this.ensureIntervalSchedule(intervalSeconds),
			removeIntervalSchedule: () => this.removeIntervalSchedule(),
			scheduleRetry: (at, attempt) =>
				this.scheduleMarketRetry(at, attempt, null),
			checkpoint: (artifacts) => this.checkpoint(artifacts),
			persistMachine: (nextMachine, settlement) =>
				this.persistMachine(nextMachine, settlement),
			persistOrderIntent: (cycleId, intent) =>
				this.persistOrderIntent(cycleId, intent),
			submitPaperOrder: (intent, marketPrice, portfolio, _at, _config, artifacts) =>
				this.submitPaperOrder(
					intent,
					marketPrice,
					portfolio,
					identity,
					configuration,
					undefined,
					artifacts,
				),
			submitLiveOrder: (settings, intent, riskDecision, authorization) =>
				this.submitLiveOrder(settings, intent, riskDecision, authorization),
			submitPerpOrder: (settings, intent, riskDecision, marketPrice) =>
				this.submitPerpSignalOrder(settings, intent, riskDecision, marketPrice),
			reconcilePaperOrder: (intent) => this.reconcilePaperOrder(intent, identity),
			reconcileLiveOrder: (settings, intent, riskDecision, portfolio) =>
				this.reconcileLiveOrder(settings, intent, riskDecision, portfolio),
			reconcilePerpOrder: (settings, intent) =>
				this.reconcilePerpSignalOrder(settings, intent),
			persistCycle: (cycleArtifacts, nextMachine) =>
				this.persistCycle(cycleArtifacts, nextMachine),
			loadKnownProtectiveOrderIds: () => this.loadKnownProtectiveOrderIds(),
			getKillContext: () => {
				const context = this.state.machine?.context;
				if (context?.killRequestId == null) {
					return null;
				}
				return {
					killRequestId: context.killRequestId,
					permissions: context.permissions,
				};
			},
			applyKilledAccount: (account) => {
				// Live : la fenêtre réconciliée vient du compte réel (inchangé).
				const dailyRisk = resolveDailyRiskWindow(
					this.state.dailyRiskWindow,
					account.observedAt,
					account.accountEquity,
				);
				this.setState({
					...this.state,
					portfolio: account.portfolio,
					dailyRiskWindow: dailyRisk.window,
					dailyPnl: dailyRisk.dailyPnl,
					updatedAt: Date.now(),
				});
			},
		});
	}

	/**
	 * Planification des réveils (models/cycle-schedule.md §2) : grille cron
	 * alignée quand l'intervalle le permet, sinon intervalle. Un état legacy
	 * (sans `kind`) ou une résolution différente annule l'ancienne
	 * planification avant d'en créer une nouvelle ; une planification déjà
	 * conforme est réutilisée (jamais deux réveils pour la même instance).
	 */
	private async ensureIntervalSchedule(intervalSeconds: number) {
		const resolution = resolveCycleSchedule(intervalSeconds);
		const current = this.state.schedule;
		if (current !== null && scheduleMatches(current, resolution)) {
			const existing = await this.getScheduleById(current.id);
			if (existing !== undefined) return existing;
		} else if (current !== null) {
			await this.cancelSchedule(current.id);
		}
		const schedule =
			resolution.kind === "cron"
				? await this.schedule(resolution.expression, "scheduledTick")
				: await this.scheduleEvery(intervalSeconds, "scheduledTick");
		this.setState({
			...this.state,
			schedule: {
				id: schedule.id,
				intervalSeconds,
				kind: resolution.kind,
				...(resolution.kind === "cron"
					? { expression: resolution.expression }
					: {}),
			},
			updatedAt: Date.now(),
		});
		return schedule;
	}

	/**
	 * Bougie de décision manquée (models/cycle-schedule.md §3) : projection
	 * pure après un cycle terminé ; émission télémétrie et notification une
	 * seule fois par bougie. Aucune transition n'en dépend.
	 */
	private emitMissedDecision(
		configuration: AgentConfiguration,
		cycleEvent: TradingTelemetryEvent,
		candleClosedAt: number,
	): void {
		const event = projectMissedDecisionTelemetry(
			cycleEvent,
			Date.now(),
			candleClosedAt,
		);
		console.warn(
			JSON.stringify({
				event: "decision_window_missed",
				agentId: this.name,
				productId: configuration.productId,
				decisionCandleClosedAt: candleClosedAt,
				timeframe: configuration.timeframe,
			}),
		);
		emitTradingTelemetry(this.env.TRADING_TELEMETRY, event);
		this.emitOperatorSideEffects("decision", event);
	}

	/**
	 * Sonde de version (post-mortem 2026-10-30) : un DO épinglé à une
	 * ancienne classe ne expose pas cette méthode — l'appel échoue et la
	 * route répond STALE_DURABLE_OBJECT au lieu de laisser diagnostiquer
	 * le pinning au comportement. agentVersion monte à chaque capacité.
	 */
	getBuildInfo(): { readonly sha: string; readonly agentVersion: number } {
		return { sha: this.env.BUILD_SHA ?? "unknown", agentVersion: 2 };
	}

	/**
	 * Producteur SHADOW (models/ai-trend-signal.md §3-4) : signal IA produit
	 * et persisté, jamais consommé — fire-and-forget après un fetch marché
	 * réussi, aucun événement ni transition du cycle n'en dépend.
	 */
	private collectAiTrendShadow(
		configuration: AgentConfiguration,
		triggeredAt: number,
		snapshot: MarketSnapshot,
	): void {
		const gatewayKey = this.env.AI_GATEWAY_KEY;
		if (gatewayKey === undefined || this.env.AI_TREND_MODE === "DISABLED") {
			return;
		}
		void this.collectAiTrendShadowTask(
			configuration,
			triggeredAt,
			snapshot,
			gatewayKey,
		).catch((error) => {
			console.warn(
				JSON.stringify({
					event: "ai_trend_error",
					agentId: this.name,
					message: error instanceof Error ? error.message : String(error),
				}),
			);
		});
	}

	/** Grille propre du signal (amendement 2026-10-30) : fenêtre dédiée du
	 * service marché quand `AI_TREND_TIMEFRAME` diffère du timeframe du
	 * produit ; sinon les bougies du cycle sont réutilisées telles quelles. */
	private async collectAiTrendShadowTask(
		configuration: AgentConfiguration,
		triggeredAt: number,
		snapshot: MarketSnapshot,
		gatewayKey: string,
	): Promise<void> {
		const trendTimeframe = resolveTrendTimeframe(
			this.env.AI_TREND_TIMEFRAME,
			configuration.timeframe,
		);
		const timeframeMs = TIMEFRAME_MILLISECONDS[trendTimeframe];
		let candles: readonly Candle[] = snapshot.candles;
		if (trendTimeframe !== configuration.timeframe) {
			const fetched = await fetchCandlesViaMarketService(
				this.env.MARKET_DATA,
				this.env.INTERNAL_SERVICE_TOKEN,
				{
					productId: configuration.productId,
					timeframe: trendTimeframe,
					limit: AI_TREND_CANDLE_LIMIT,
					candleClosedAt: Math.floor(triggeredAt / timeframeMs) * timeframeMs,
					timeframeMs,
				},
			);
			// Échec de la fenêtre dédiée ⇒ aucune production : dégradation sûre,
			// jamais de repli sur une autre grille.
			candles = fetched.ok ? fetched.candles : [];
		}
		await collectTrendSignal({
			productId: configuration.productId,
			timeframe: trendTimeframe,
			timeframeMs,
			triggeredAt,
			candles,
			nowMs: Date.now,
			decide: (request) =>
				requestGatewayDecision("jev", request, { gatewayKey }),
			persist: (record) => this.persistAiTrendSignal(record),
			log: (entry) =>
				console.log(JSON.stringify({ agentId: this.name, ...entry })),
		});
		// §9 A/B : la batterie v2 est collectée en parallèle de la v1 sur les
		// mêmes bougies.
		if (this.env.AI_TREND_V2 === "true") {
			await collectTrendSignalV2({
				productId: configuration.productId,
				timeframe: trendTimeframe,
				timeframeMs,
				triggeredAt,
				candles,
				nowMs: Date.now,
				decide: (request) =>
					requestGatewayDecision("jev", request, { gatewayKey }),
				persist: (record) => this.persistAiTrendSignal(record),
				log: (entry) =>
					console.log(JSON.stringify({ agentId: this.name, ...entry })),
			});
		}
	}

	/** Clé `(product_id, candle_closed_at, question_version, timeframe)` (INV 8) :
	 * les lignes SHADOW ne sont jamais réécrites (INV 12) ; seules les lignes
	 * RETROSPECTIVE existantes sont mises à jour en cas de conflit. */
	private persistAiTrendSignal({
		signal,
		meta,
		collection,
		questionVersion,
		thresholdBps,
		timeframe,
	}: AiTrendSignalRecord): void {
		const now = Date.now();
		this.sql`
      INSERT INTO ai_trend_signals (
        product_id, candle_closed_at, observed_at, bias, probability,
        provider, latency_ms, input_tokens, collection, question_version,
        timeframe, threshold_bps, created_at
      ) VALUES (
        ${signal.productId}, ${signal.candleClosedAt}, ${signal.observedAt},
        ${signal.bias}, ${signal.probability}, ${signal.provider},
        ${meta.latencyMs}, ${meta.inputTokens ?? null}, ${collection},
        ${questionVersion}, ${timeframe}, ${thresholdBps}, ${now}
      )
      ON CONFLICT(product_id, candle_closed_at, question_version, timeframe) DO UPDATE SET
        observed_at = excluded.observed_at,
        bias = excluded.bias,
        probability = excluded.probability,
        provider = excluded.provider,
        latency_ms = excluded.latency_ms,
        input_tokens = excluded.input_tokens,
        collection = excluded.collection,
        question_version = excluded.question_version,
        timeframe = excluded.timeframe,
        threshold_bps = excluded.threshold_bps,
        created_at = excluded.created_at
      WHERE ai_trend_signals.collection = 'RETROSPECTIVE'
    `;
	}

	/**
	 * Collecteur rétrospectif — protocole A (models/ai-trend-signal.md §7.A).
	 * Commande admin authentifiée : fenêtre alignée sur la grille, bornée à
	 * AI_TREND_RETROSPECTIVE_MAX_CANDLES bougies par appel. Les lignes SHADOW
	 * ne sont jamais réécrites (INV 12) ; tout rapport issu de ce collecteur
	 * porte RETROSPECTIVE_POSSIBLY_CONTAMINATED.
	 */
	async collectAiTrendRetrospective(
		input: unknown,
	): Promise<
		| { ok: true; report: RetrospectiveCollectReport }
		| { ok: false; code: string }
	> {
		const gatewayKey = this.env.AI_GATEWAY_KEY;
		if (gatewayKey === undefined || this.env.AI_TREND_MODE === "DISABLED") {
			return { ok: false, code: "AI_TREND_DISABLED" };
		}
		const command = parseRetrospectiveCommand(input);
		if (!command.ok) return { ok: false, code: command.error.code };
		const timeframeMs = TIMEFRAME_MILLISECONDS[command.value.timeframe];
		const productId = command.value.productId;
		const from = command.value.fromCandleClosedAt;
		const to = command.value.toCandleClosedAt;
		const loadExisting = async (questionVersion: "v1" | "v2") => {
			const rows = this.sql<{ candle_closed_at: number; collection: string }>`
          SELECT candle_closed_at, collection FROM ai_trend_signals
          WHERE product_id = ${productId} AND candle_closed_at BETWEEN ${from} AND ${to}
            AND question_version = ${questionVersion}
        `;
			const map = new Map<number, AiTrendCollection>();
			for (const row of rows) {
				map.set(row.candle_closed_at, row.collection as AiTrendCollection);
			}
			return map;
		};
		const report =
			command.value.questionVersion === "v2"
				? await this.collectRetrospectiveV2(command.value, {
						productId,
						timeframeMs,
						from,
						to,
						gatewayKey,
						loadExisting,
					})
				: await collectRetrospectiveTrendSignals({
						productId,
						timeframe: command.value.timeframe,
						timeframeMs,
						candleLimit: command.value.candleLimit,
						fromCandleClosedAt: from,
						toCandleClosedAt: to,
						force: command.value.force,
						fetchCandles: (request) =>
							fetchCandlesViaMarketService(
								this.env.MARKET_DATA,
								this.env.INTERNAL_SERVICE_TOKEN,
								request,
							),
						decide: (request) =>
							requestGatewayDecision("jev", request, { gatewayKey }),
						loadExisting: async () => loadExisting("v1"),
						persist: (record) => this.persistAiTrendSignal(record),
						nowMs: Date.now,
						log: (entry) =>
							console.log(JSON.stringify({ agentId: this.name, ...entry })),
					});
		return { ok: true, report };
	}

	/** Branchement v2 du collecteur rétrospectif (§9) : une seule fenêtre
	 * marché pour tout le lot, features par bougie de référence. */
	private async collectRetrospectiveV2(
		command: {
			productId: string;
			timeframe: string;
			candleLimit: number;
			force: boolean;
		},
		scope: {
			productId: string;
			timeframeMs: number;
			from: number;
			to: number;
			gatewayKey: string;
			loadExisting: (
				questionVersion: "v1" | "v2",
			) => Promise<ReadonlyMap<number, AiTrendCollection>>;
		},
	): Promise<RetrospectiveCollectReport> {
		const spanCandles = (scope.to - scope.from) / scope.timeframeMs;
		const limit = Math.min(
			300,
			spanCandles + Math.max(command.candleLimit, 70) + 2,
		);
		return collectRetrospectiveTrendSignalsV2({
			productId: scope.productId,
			timeframe: command.timeframe,
			timeframeMs: scope.timeframeMs,
			candleLimit: command.candleLimit,
			fromCandleClosedAt: scope.from,
			toCandleClosedAt: scope.to,
			force: command.force,
			fetchWindowCandles: () =>
				fetchCandlesViaMarketService(
					this.env.MARKET_DATA,
					this.env.INTERNAL_SERVICE_TOKEN,
					{
						productId: scope.productId,
						timeframe: command.timeframe,
						limit,
						candleClosedAt: scope.to,
						timeframeMs: scope.timeframeMs,
					},
				),
			decide: (request) =>
				requestGatewayDecision("jev", request, {
					gatewayKey: scope.gatewayKey,
				}),
			loadExisting: async () => scope.loadExisting("v2"),
			persist: (record) => this.persistAiTrendSignal(record),
			nowMs: Date.now,
			log: (entry) =>
				console.log(JSON.stringify({ agentId: this.name, ...entry })),
		});
	}

	/**
	 * Lecture calibration (§8) : lignes jointes signal + issue réalisée au
	 * créneau h, stratifiablees par collection. Une fenêtre historique par
	 * produit via le service marché ; issues non closes → PENDING (INV 13).
	 */
	async getAiTrendCalibration(
		query: Parameters<typeof parseCalibrationQuery>[0],
	): Promise<
		| { ok: true; generatedAt: number; rows: readonly TrendOutcomeRow[] }
		| { ok: false; code: string }
	> {
		const parsed = parseCalibrationQuery(query);
		if (!parsed.ok) return { ok: false, code: parsed.code };
		const { from, to, collection, horizon, timeframe, timeframeMs } =
			parsed.query;
		const raw = this.sql<{
			product_id: string;
			candle_closed_at: number;
			observed_at: number;
			bias: AiTrendBias;
			probability: number;
			collection: AiTrendCollection;
			question_version: string;
			threshold_bps: number | null;
		}>`
      SELECT product_id, candle_closed_at, observed_at, bias, probability,
             collection, question_version, threshold_bps
      FROM ai_trend_signals
      WHERE candle_closed_at BETWEEN ${from} AND ${to}
      ORDER BY product_id, candle_closed_at
    `;
		const filtered = raw.filter(
			(row) => collection === "ALL" || row.collection === collection,
		);
		const byProduct = new Map<string, typeof filtered>();
		for (const row of filtered) {
			const list = byProduct.get(row.product_id) ?? [];
			list.push(row);
			byProduct.set(row.product_id, list);
		}
		const now = Date.now();
		const rows: TrendOutcomeRow[] = [];
		for (const [productId, productRows] of byProduct) {
			// Fetch chunké ≤ 290 bougies (la limite 300 du service tronquait
			// les issues de queue) + comblement ciblé des PENDING.
			const candlesByStart = new Map<number, Candle>();
			for (const window of planOutcomeFetchWindows(
				from,
				to,
				timeframeMs,
				horizon,
			)) {
				const fetched = await fetchCandlesViaMarketService(
					this.env.MARKET_DATA,
					this.env.INTERNAL_SERVICE_TOKEN,
					{
						productId,
						timeframe,
						limit: window.limit,
						candleClosedAt: window.endMs + timeframeMs,
						timeframeMs,
					},
				);
				if (fetched.ok) {
					for (const candle of fetched.candles)
						candlesByStart.set(candle.start, candle);
				}
			}
			const resolveRows = (
				input: readonly TrendSignalRow[],
			): readonly TrendOutcomeRow[] =>
				resolveTrendOutcomes(
					input,
					[...candlesByStart.values()],
					timeframeMs,
					horizon,
					now,
				);
			let resolved = resolveRows(
				productRows.map((row) => ({
					productId: row.product_id,
					candleClosedAt: row.candle_closed_at,
					observedAt: row.observed_at,
					bias: row.bias,
					probability: row.probability,
					collection: row.collection,
					questionVersion: row.question_version,
					thresholdBps: row.threshold_bps,
				})),
			);
			// Comblement : une fenêtre ciblée sur les bougies d'issue manquantes.
			const pending = resolved.filter((row) => row.outcome === "PENDING");
			if (pending.length > 0) {
				const needed = new Set<number>();
				for (const row of pending) {
					needed.add(row.candleClosedAt - timeframeMs);
					needed.add(row.candleClosedAt + (horizon - 1) * timeframeMs);
				}
				const missing = [...needed].filter(
					(start) => !candlesByStart.has(start),
				);
				if (missing.length > 0) {
					const minStart = Math.min(...missing);
					const maxStart = Math.max(...missing);
					const fill = await fetchCandlesViaMarketService(
						this.env.MARKET_DATA,
						this.env.INTERNAL_SERVICE_TOKEN,
						{
							productId,
							timeframe,
							limit: Math.min(
								300,
								Math.floor((maxStart - minStart) / timeframeMs) + 2,
							),
							candleClosedAt: maxStart + timeframeMs,
							timeframeMs,
						},
					);
					if (fill.ok) {
						for (const candle of fill.candles)
							candlesByStart.set(candle.start, candle);
						const pendingKeys = new Set(
							pending.map((row) => row.candleClosedAt),
						);
						resolved = resolved.map((row) =>
							pendingKeys.has(row.candleClosedAt) && row.outcome === "PENDING"
								? (resolveRows([row])[0] ?? row)
								: row,
						);
					}
				}
			}
			rows.push(...resolved);
		}
		return { ok: true, generatedAt: now, rows };
	}

	private async removeIntervalSchedule(): Promise<void> {
		if (this.state.schedule === null) return;
		await this.cancelSchedule(this.state.schedule.id);
		this.setState({
			...this.state,
			schedule: null,
			updatedAt: Date.now(),
		});
	}

	private async persistMachine(
		machine: PersistedTradingMachine,
		settlement?: PaperSettlement,
	): Promise<void> {
		const productId = this.state.configuration?.productId;
		const revision = settlement && productId && this.passiveEnabled
			? { paperRevision: this.passiveStore.revision(productId) } : {};
		this.setState({
			...this.state,
			...settlement,
			...revision,
			machine,
			enabled: machineIsEnabled(machine.value),
			updatedAt: Date.now(),
		});
	}

	/** En paper, les faits et leur cycle parent partagent toujours le même commit. */
	private writeCycle(
		artifacts: CycleArtifacts,
		productId: ProductId | undefined,
		write: (evidence?: PaperEvidenceStore) => void,
	): void {
		const session = this.state.portfolioSession;
		const configuration = productId === undefined
			? this.state.configuration
			: session?.configuration;
		if (configuration?.executionMode !== "paper") {
			write();
			return;
		}
		const portfolio = productId === undefined
			? this.state.portfolio
			: session?.products[productId]?.portfolio;
		if (!portfolio) throw new Error("PERSISTENCE_FAILURE");
		this.ctx.storage.transactionSync(() => {
			const evidence = this.paperEvidence;
			// Le solde de l'agent reste celui d'avant l'ordre jusqu'à PERSIST_SUCCEEDED.
			evidence.checkpoint(artifacts, configuration, portfolio.positionQuantity, productId);
			write(evidence);
		});
	}

	private async checkpoint(
		artifacts: CycleArtifacts,
		productId?: ProductId,
	): Promise<
		ReturnType<typeof ok<void>> | ReturnType<typeof err<WorkflowError>>
	> {
		try {
			const now = Date.now();
			const phase =
				productId === undefined
					? (this.state.machine?.value ?? "unknown")
					: (this.state.portfolioSession?.products[productId]?.machine.value ??
						"unknown");
			const outcome =
				productId === undefined
					? (this.state.machine?.context.outcome ?? "RUNNING")
					: (this.state.portfolioSession?.products[productId]?.machine.context
							.outcome ?? "RUNNING");
			this.writeCycle(artifacts, productId, (evidence) => {
				this.sql`
        INSERT INTO dodash_cycles (
          cycle_id, triggered_at, completed_at, phase, outcome,
          artifacts_json, error_json, product_id, updated_at
        ) VALUES (
          ${artifacts.cycleId}, ${artifacts.triggeredAt}, NULL,
          ${phase},
          ${outcome},
          ${JSON.stringify(artifacts)}, NULL, ${productId ?? null}, ${now}
        )
        ON CONFLICT(cycle_id) DO UPDATE SET
          phase = excluded.phase,
          outcome = excluded.outcome,
          artifacts_json = excluded.artifacts_json,
          updated_at = excluded.updated_at
        WHERE ${evidence ? 0 : 1} OR (dodash_cycles.completed_at IS NULL AND dodash_cycles.outcome != 'ORDER_PENDING')
      `;
			});
			return ok(undefined);
		} catch {
			return err(storageError());
		}
	}

	private loadArtifacts(
		cycleId: string,
		productId?: ProductId,
	): CycleArtifacts | null {
		const row =
			productId === undefined
				? this.sql<{ artifacts_json: string }>`
            SELECT artifacts_json FROM dodash_cycles WHERE cycle_id = ${cycleId} LIMIT 1
          `.at(0)
				: this.sql<{ artifacts_json: string }>`
            SELECT artifacts_json FROM dodash_cycles
            WHERE cycle_id = ${cycleId} AND product_id = ${productId}
            LIMIT 1
          `.at(0);
		return row === undefined
			? null
			: parseJson<CycleArtifacts>(row.artifacts_json);
	}

	private async persistOrderIntent(
		cycleId: string,
		intent: OrderIntent,
		productId?: ProductId,
	): Promise<
		ReturnType<typeof ok<void>> | ReturnType<typeof err<WorkflowError>>
	> {
		try {
			const now = Date.now();
			const existing = this.sql<{ intent_json: string }>`
        SELECT intent_json FROM dodash_orders
        WHERE client_order_id = ${intent.clientOrderId}
        LIMIT 1
      `.at(0);
			const serialized = JSON.stringify(intent);
			if (existing !== undefined && existing.intent_json !== serialized) {
				return err(storageError(false));
			}
			this.sql`
        INSERT INTO dodash_orders (
          client_order_id, cycle_id, intent_json, status,
          exchange_order_id, execution_json, product_id, created_at, updated_at
        ) VALUES (
          ${intent.clientOrderId}, ${cycleId}, ${serialized}, 'INTENT_PERSISTED',
          NULL, NULL, ${productId ?? null}, ${now}, ${now}
        )
        ON CONFLICT(client_order_id) DO UPDATE SET
          updated_at = excluded.updated_at
      `;
			return ok(undefined);
		} catch {
			return err(storageError());
		}
	}

	private readonly paperSql: SqlExecutor = (strings, ...values) =>
		this.sql(strings, ...values);

	private async submitPaperOrder(
		intent: OrderIntent,
		marketPrice: number,
		portfolio: TradingAgentState["portfolio"],
		identity: CycleInvocationIdentity,
		configuration: AgentConfiguration,
		productId?: ProductId,
		artifacts?: CycleArtifacts,
	): Promise<OrderSubmission> {
		const passive = deferredPaper(configuration) ? this.passiveStore : undefined;
		if (passive && intent.type === "LIMIT") {
			try {
				const source = artifacts ?? this.loadArtifacts(identity.cycleId, productId);
				const context = productId === undefined ? this.state.machine?.context
					: this.state.portfolioSession?.products[productId]?.machine.context;
				if (!source || source.cycleId !== identity.cycleId || context?.cycleId !== identity.cycleId ||
					JSON.stringify(source.order) !== JSON.stringify(intent)) throw new Error("PERSISTENCE_FAILURE");
				// Aucun await entre la relecture des engagements et le commit conditionnel.
				return passive.accept(source, configuration, portfolio, this.availableExposure(productId),
					context.permissions.canTrade && context.shutdownMode === "none", productId);
			} catch {
				return { status: "UNKNOWN", error: storageError() };
			}
		}
		return submitStoredPaperOrder(
			this.paperSql,
			intent,
			marketPrice,
			portfolio,
			identity,
			configuration,
			productId,
			{
				transactionSync: (write) => this.ctx.storage.transactionSync(write),
				evidence: this.paperEvidence,
				...(passive && { passive }),
			},
		);
	}

	private async reconcilePaperOrder(
		intent: OrderIntent,
		identity: CycleInvocationIdentity,
		productId?: ProductId,
	): Promise<
		| ReturnType<typeof ok<OrderSubmission>>
		| ReturnType<typeof err<WorkflowError>>
	> {
		const context = productId === undefined
			? this.state.machine?.context
			: this.state.portfolioSession?.products[productId]?.machine.context;
		if (this.passiveEnabled && intent.type === "LIMIT") {
			try {
				if (this.passiveStore.pending(identity.cycleId, intent)) return ok({ status: "LIMIT_ACCEPTED" });
			} catch {
				return err(storageError());
			}
		}
		const result = await reconcileStoredPaperOrder(this.paperSql, intent, identity, productId);
		// Après rollback, une intention sans fill n'est pas un refus du broker.
		// Garder la cause au fil des retries de lecture, y compris après reprise.
		if (
			context?.cycleId === identity.cycleId &&
			context.clientOrderId === intent.clientOrderId &&
			context.lastError?.code === "PERSISTENCE_FAILURE"
		) {
			if (!result.ok) return err(storageError());
			if (result.value.status === "REJECTED") return err(storageError(false));
		}
		return result;
	}

	private loadExchangeOrderId(clientOrderId: string): string | null {
		const row = this.sql<{ exchange_order_id: string | null }>`
      SELECT exchange_order_id FROM dodash_orders
      WHERE client_order_id = ${clientOrderId}
      LIMIT 1
    `.at(0);
		return row?.exchange_order_id ?? null;
	}

	private loadKnownProtectiveOrderIds(): Result<
		readonly string[],
		WorkflowError
	> {
		try {
			const rows = this.sql<{ execution_json: string }>`
        SELECT execution_json FROM dodash_orders
        WHERE execution_json IS NOT NULL
      `;
			const orderIds = new Set<string>();
			for (const row of rows) {
				const submission = parseJson<OrderSubmission>(row.execution_json);
				if (
					submission !== null &&
					"protectiveOrderId" in submission &&
					typeof submission.protectiveOrderId === "string" &&
					submission.protectiveOrderId.length > 0
				) {
					orderIds.add(submission.protectiveOrderId);
				}
			}
			return ok(Object.freeze([...orderIds]));
		} catch {
			return err(storageError(false));
		}
	}

	private persistLiveOrderResult(
		intent: OrderIntent,
		submission: OrderSubmission,
	): Result<void, WorkflowError> {
		try {
			const exchangeOrderId =
				"exchangeOrderId" in submission
					? (submission.exchangeOrderId ?? null)
					: null;
			const status =
				submission.status === "CONFIRMED"
					? "CONFIRMED"
					: submission.status === "PROTECTION_FAILED"
						? "PROTECTION_FAILED"
						: submission.status === "TERMINAL_FAILED"
							? "TERMINAL_FAILED"
							: submission.status === "NO_SELL_NEEDED"
								? "NO_SELL_NEEDED"
								: submission.status === "REJECTED"
									? "REJECTED"
									: exchangeOrderId === null
										? "OUTCOME_UNKNOWN"
										: "ACKNOWLEDGED";
			const executionJson =
				submission.status === "UNKNOWN" ? null : JSON.stringify(submission);
			const now = Date.now();
			this.sql`
        UPDATE dodash_orders SET
          status = ${status},
          exchange_order_id = COALESCE(${exchangeOrderId}, exchange_order_id),
          execution_json = ${executionJson},
          updated_at = ${now}
        WHERE client_order_id = ${intent.clientOrderId}
      `;
			return ok(undefined);
		} catch {
			return err(storageError());
		}
	}

	private loadProtectedSellCheckpoint(
		clientOrderId: string,
	): Result<CoinbaseProtectedSellCheckpoint | null, WorkflowError> {
		try {
			const row = this.sql<{ checkpoint_json: string }>`
        SELECT checkpoint_json FROM dodash_sell_workflows
        WHERE client_order_id = ${clientOrderId}
        LIMIT 1
      `.at(0);
			if (row === undefined) return ok(null);
			const checkpoint = parseJson<CoinbaseProtectedSellCheckpoint>(
				row.checkpoint_json,
			);
			return checkpoint === null ? err(storageError(false)) : ok(checkpoint);
		} catch {
			return err(storageError(false));
		}
	}

	private protectedSellPersistence(
		intent: OrderIntent,
	): Result<CoinbaseProtectedSellPersistence, WorkflowError> {
		const restored = this.loadProtectedSellCheckpoint(intent.clientOrderId);
		if (!restored.ok) return restored;
		return ok({
			restored: restored.value,
			persist: async (checkpoint) => {
				try {
					const now = Date.now();
					this.sql`
            INSERT INTO dodash_sell_workflows (
              client_order_id, checkpoint_json, updated_at
            ) VALUES (
              ${intent.clientOrderId}, ${JSON.stringify(checkpoint)}, ${now}
            )
            ON CONFLICT(client_order_id) DO UPDATE SET
              checkpoint_json = excluded.checkpoint_json,
              updated_at = excluded.updated_at
          `;
					return ok(undefined);
				} catch {
					return err(storageError());
				}
			},
		});
	}

	private async submitLiveOrder(
		settings: CoinbaseExecutionSettings,
		intent: OrderIntent,
		riskDecision: ApprovedRiskDecision,
		authorization: ExecutionAuthorization,
	): Promise<OrderSubmission> {
		const protection = protectionFromRisk(riskDecision);
		let submission: OrderSubmission;
		if (intent.side === "SELL") {
			const protectiveOrderIds = this.loadKnownProtectiveOrderIds();
			if (!protectiveOrderIds.ok) {
				return {
					status: "TERMINAL_FAILED",
					exchangeOrderId: null,
					fill: null,
					error: protectiveOrderIds.error,
				};
			}
			const persistence = this.protectedSellPersistence(intent);
			if (!persistence.ok) {
				return {
					status: "TERMINAL_FAILED",
					exchangeOrderId: null,
					fill: null,
					error: persistence.error,
				};
			}
			submission = await executeCoinbaseProtectedSell(
				settings,
				intent,
				this.state.machine?.context.permissions ?? {
					canControl: false,
					canTrade: false,
				},
				protectiveOrderIds.value,
				{
					stopLossBps: this.state.configuration?.risk.stopLossBps ?? 0,
					takeProfitBps: this.state.configuration?.risk.takeProfitBps ?? 0,
				},
				{},
				persistence.value,
			);
		} else {
			submission = await submitCoinbaseOrder(
				settings,
				intent,
				authorization,
				{},
				protection,
			);
		}
		const persisted = this.persistLiveOrderResult(intent, submission);
		if (persisted.ok || submission.status !== "UNKNOWN") return submission;
		return {
			status: "UNKNOWN",
			error: executionError("ORDER_OUTCOME_UNKNOWN", true),
		};
	}

	private perpRunner(
		settings: HyperliquidExecutionSettings,
	): HyperliquidPerpRunner {
		return createHyperliquidPerpRunner({
			settings,
			store: createSqlitePerpOrderStore(this.perpSqlAdapter()),
			dependencies: { now: () => Date.now() },
		});
	}

	private async submitPerpSignalOrder(
		settings: HyperliquidExecutionSettings,
		intent: OrderIntent,
		_riskDecision: ApprovedRiskDecision,
		marketPrice: number,
	): Promise<OrderSubmission> {
		const portfolio = this.state.portfolio;
		const perpIntent = toPerpIntent({
			intent: {
				productId: intent.productId,
				side: intent.side,
				quantity: intent.quantity,
				type: intent.type,
				limitPrice: intent.limitPrice,
			},
			markPrice: marketPrice,
		});
		if (perpIntent === null) {
			return {
				status: "REJECTED",
				error: executionWorkflowError("ORDER_REJECTED", false),
			};
		}
		const account = await fetchHyperliquidAccountState(settings);
		if (account === null) {
			return {
				status: "REJECTED",
				error: executionWorkflowError("ORDER_REJECTED", false),
			};
		}
		const gate = derivePerpRiskGate({
			snapshot: account,
			coin: "BTC" === hyperliquidCoin(perpIntent.productId) ? "BTC" : "ETH",
			markPrice: marketPrice,
			dailyPnl: this.state.dailyPnl,
		});
		const runner = this.perpRunner(settings);
		const result = await runner.runOrder({
			intent: perpIntent,
			gate,
			clientOrderId: intent.clientOrderId,
		});
		if (result.status === "SETTLED" && result.outcome === "ACCEPTED") {
			return {
				status: "CONFIRMED",
				exchangeOrderId: result.clientOrderId,
				portfolio,
				fill: null,
			};
		}
		if (result.status === "SETTLED" && result.outcome === "REJECTED") {
			return {
				status: "REJECTED",
				error: executionWorkflowError("ORDER_REJECTED", false),
			};
		}
		if (result.status === "REFUSED") {
			return {
				status: "REJECTED",
				error: executionWorkflowError("ORDER_REJECTED", false),
			};
		}
		return {
			status: "UNKNOWN",
			error: executionWorkflowError("ORDER_OUTCOME_UNKNOWN", true),
		};
	}

	private async reconcilePerpSignalOrder(
		settings: HyperliquidExecutionSettings,
		intent: OrderIntent,
	): Promise<Result<OrderSubmission, WorkflowError>> {
		const runner = this.perpRunner(settings);
		const report = await runner.recoverPending();
		void report;
		return ok({
			status: "CONFIRMED",
			exchangeOrderId: intent.clientOrderId,
			portfolio: this.state.portfolio,
			fill: null,
		} satisfies OrderSubmission);
	}

	private async reconcileLiveOrder(
		settings: CoinbaseExecutionSettings,
		intent: OrderIntent,
		riskDecision: ApprovedRiskDecision,
		portfolio: TradingAgentState["portfolio"],
	): Promise<Result<OrderSubmission, WorkflowError>> {
		const protection = protectionFromRisk(riskDecision);
		if (intent.side === "SELL") {
			const protectiveOrderIds = this.loadKnownProtectiveOrderIds();
			if (!protectiveOrderIds.ok) return protectiveOrderIds;
			const persistence = this.protectedSellPersistence(intent);
			if (!persistence.ok) return persistence;
			const submission = await executeCoinbaseProtectedSell(
				settings,
				intent,
				this.state.machine?.context.permissions ?? {
					canControl: false,
					canTrade: false,
				},
				protectiveOrderIds.value,
				{
					stopLossBps: this.state.configuration?.risk.stopLossBps ?? 0,
					takeProfitBps: this.state.configuration?.risk.takeProfitBps ?? 0,
				},
				{},
				persistence.value,
			);
			const persisted = this.persistLiveOrderResult(intent, submission);
			return persisted.ok ? ok(submission) : err(reconciliationError());
		}
		let exchangeOrderId = this.loadExchangeOrderId(intent.clientOrderId);
		if (exchangeOrderId === null) {
			const replayAuthorization = createCoinbaseAuthorization(
				settings,
				"POST",
				COINBASE_CREATE_ORDER_PATH,
			);
			if (!replayAuthorization.ok) return err(reconciliationError(false));

			const replay = await submitCoinbaseOrder(
				settings,
				intent,
				replayAuthorization.value,
				{},
				intent.side === "BUY" ? protection : undefined,
			);
			if (replay.status === "REJECTED") {
				const persisted = this.persistLiveOrderResult(intent, replay);
				return persisted.ok ? ok(replay) : err(reconciliationError());
			}
			if (replay.status === "CONFIRMED") {
				const persisted = this.persistLiveOrderResult(intent, replay);
				return persisted.ok ? ok(replay) : err(reconciliationError());
			}
			if (replay.status !== "UNKNOWN") return err(reconciliationError(false));
			exchangeOrderId = replay.exchangeOrderId ?? null;
			if (exchangeOrderId === null) return err(reconciliationError());
			if (!this.persistLiveOrderResult(intent, replay).ok) {
				return err(reconciliationError());
			}
		}

		const path = coinbaseOrderPath(exchangeOrderId);
		const lookupAuthorization = createCoinbaseAuthorization(
			settings,
			"GET",
			path,
		);
		if (!lookupAuthorization.ok) return err(reconciliationError(false));
		const reconciled = await getCoinbaseOrder(
			settings,
			intent,
			exchangeOrderId,
			lookupAuthorization.value,
			portfolio,
			{},
			intent.side === "BUY" ? protection : undefined,
		);
		if (!reconciled.ok) return reconciled;
		if (intent.side === "BUY" && reconciled.value.status === "CONFIRMED") {
			const protectiveOrderId = reconciled.value.protectiveOrderId;
			if (protectiveOrderId === undefined) {
				return err(reconciliationError(false));
			}
			const confirmedProtection =
				reconciled.value.fill === null
					? err({
							phase: "reconciliation" as const,
							code: "INVALID_RESPONSE" as const,
							retryable: false,
						})
					: await confirmCoinbaseProtectiveOrder(
							settings,
							intent.productId,
							protectiveOrderId,
							protection,
							{},
							reconciled.value.fill.quantity,
						);
			if (!confirmedProtection.ok) {
				const killed = await executeCoinbaseKill(
					settings,
					intent.productId,
					{ canControl: true, canTrade: true },
					`protection-${intent.clientOrderId}`,
				);
				if (!killed.ok) {
					return err({ ...killed.error, phase: "reconciliation" });
				}
				const protectionFailure: OrderSubmission = {
					status: "PROTECTION_FAILED",
					exchangeOrderId: reconciled.value.exchangeOrderId,
					portfolio: killed.value.portfolio,
					fill: reconciled.value.fill,
					protectiveOrderId,
					accountEquity: killed.value.accountEquity,
					otherExposureNotional: killed.value.otherExposureNotional,
					observedAt: killed.value.observedAt,
					error: { ...confirmedProtection.error, retryable: false },
				};
				if (!this.persistLiveOrderResult(intent, protectionFailure).ok) {
					return err(reconciliationError());
				}
				return ok(protectionFailure);
			}
		}
		if (!this.persistLiveOrderResult(intent, reconciled.value).ok) {
			return err(reconciliationError());
		}
		return reconciled;
	}

	private async persistCycle(
		artifacts: CycleArtifacts | null,
		machine: PersistedTradingMachine,
		productId?: ProductId,
	): Promise<Result<PaperSettlement | undefined, WorkflowError>> {
		const single = this.state.configuration;
		const configuration = productId === undefined
			? single
			: this.state.portfolioSession?.configuration;
		const passive = deferredPaper(configuration) ? this.passiveStore : undefined;
		const effectiveProduct = productId ?? single?.productId;
		const finishReduction = () => {
			if (!passive || !effectiveProduct || !artifacts?.order) return;
			const { outcome } = machine.context;
			if (outcome !== "ORDER_CONFIRMED" && outcome !== "ORDER_REJECTED" && outcome !== "RISK_REJECTED") return;
			if (passive.reduction(effectiveProduct)?.clientOrderId === artifacts.order.clientOrderId) {
				passive.finishReduction(effectiveProduct, artifacts.cycleId, outcome);
			}
		};
		if (machine.context.outcome === "ORDER_PENDING") {
			// L'admission a déjà persisté le parent. Même après annulation, ne jamais le resceller.
			try {
				return passive && artifacts?.order && artifacts.cycleId === machine.context.cycleId &&
					artifacts.order.productId === effectiveProduct && passive.pending(artifacts.cycleId, artifacts.order)
					? ok(undefined) : err(storageError(false));
			} catch {
				return err(storageError());
			}
		}
		if (
			configuration?.executionMode === "paper" &&
			(machine.context.outcome === "ORDER_CONFIRMED" || machine.context.outcome === "ORDER_REJECTED")
		) {
			if (!artifacts || artifacts.order?.productId !== (productId ?? single?.productId)) {
				return err(storageError(false));
			}
			try {
				return this.ctx.storage.transactionSync(() => {
					const result = persistPaperOrderOutcome(this.paperSql, artifacts, machine, productId, this.paperEvidence);
					if (result.ok) finishReduction();
					return result;
				});
			} catch {
				return err(storageError());
			}
		}
		if (artifacts === null) return ok(undefined);
		try {
			const now = Date.now();
			this.writeCycle(artifacts, productId, (evidence) => {
				// Seul le registre passif peut clore une admission durable. Une
				// reprise du cycle courant ne doit pas non plus sceller sa preuve.
				if (passive && this.sql`SELECT 1 FROM dodash_cycles
					WHERE cycle_id = ${artifacts.cycleId} AND outcome = 'ORDER_PENDING'`.length) return;
				// Après commit, une reprise paper ne redâte jamais la clôture.
				this.sql`
        INSERT INTO dodash_cycles (
          cycle_id, triggered_at, completed_at, phase, outcome,
          artifacts_json, error_json, product_id, updated_at
        ) VALUES (
          ${artifacts.cycleId}, ${artifacts.triggeredAt}, ${now},
          ${machine.value}, ${machine.context.outcome},
          ${JSON.stringify(artifacts)}, ${
							machine.context.lastError === null
								? null
								: JSON.stringify(machine.context.lastError)
						},
          ${productId ?? null}, ${now}
        )
        ON CONFLICT(cycle_id) DO UPDATE SET
          completed_at = excluded.completed_at,
          phase = excluded.phase,
          outcome = excluded.outcome,
          artifacts_json = excluded.artifacts_json,
          error_json = excluded.error_json,
          updated_at = excluded.updated_at
        WHERE ${evidence ? 0 : 1} OR (dodash_cycles.completed_at IS NULL AND dodash_cycles.outcome != 'ORDER_PENDING')
      `;
				evidence?.complete(artifacts.cycleId, machine.context.outcome, now);
				finishReduction();
				if (
					machine.context.outcome === "NO_ACTION" ||
					machine.context.outcome === "RISK_REJECTED" ||
					machine.context.outcome === "FAILED"
				) {
					const targetOutcome = machine.context.outcome;
					const removed = this.sql<{ cycle_id: string }>`
          DELETE FROM dodash_cycles
          WHERE outcome = ${targetOutcome}
            AND (${evidence ? 0 : 1} OR (completed_at IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM dodash_orders o WHERE o.cycle_id = dodash_cycles.cycle_id
              AND o.status IN ('INTENT_PERSISTED', 'PENDING')
            )))
            AND triggered_at < COALESCE(
              (
                SELECT triggered_at FROM dodash_cycles
                WHERE outcome = ${targetOutcome}
                ORDER BY triggered_at DESC
                LIMIT 1 OFFSET 400
              ),
              0
            )
          RETURNING cycle_id
        `;
					this.sql`
          DELETE FROM dodash_orders
          WHERE cycle_id NOT IN (SELECT cycle_id FROM dodash_cycles)
        `;
					if (evidence) for (const row of removed) {
						passive?.prune(row.cycle_id);
						evidence.prune(row.cycle_id);
					}
				}
			});
			return ok(undefined);
		} catch {
			return err(storageError());
		}
	}

	private toCycleSummary(
		artifacts: CycleArtifacts | null,
		machine: PersistedTradingMachine,
	): CycleSummary | null {
		if (artifacts === null || machine.context.outcome === "RUNNING" || machine.context.outcome === "ORDER_PENDING")
			return null;
		return Object.freeze({
			cycleId: artifacts.cycleId,
			triggeredAt: artifacts.triggeredAt,
			completedAt: Date.now(),
			outcome: machine.context.outcome,
			marketPrice: artifacts.market?.candles.at(-1)?.close ?? null,
			valuationMark: artifacts.market?.valuationMark ?? null,
			signalCount: artifacts.signals?.length ?? 0,
			clientOrderId: artifacts.order?.clientOrderId ?? null,
			exchangeOrderId: artifacts.execution?.exchangeOrderId ?? null,
			error: machine.context.lastError,
		});
	}
}
