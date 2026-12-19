import {
	type Candle,
	err,
	type OrderIntent,
	ok,
	type Result,
} from "@dodash/domain";
import { FUNDING_AVG_PERIOD } from "@dodash/indicators-prolog";
import {
	EXECUTION_PRICE_MAX_DIVERGENCE_BPS,
	type ControlPermissions,
	type WorkflowError,
} from "@dodash/models";
import type { PaperPortfolio } from "@dodash/paper-execution";
import type { RiskDecision } from "@dodash/risk";
import type { CoinbaseAccountSnapshot } from "./coinbase-account.js";
import {
	executeCoinbaseKill,
	reconcileCoinbaseOwnedAccount,
} from "./coinbase-control.js";
import {
	COINBASE_CREATE_ORDER_PATH,
	type CoinbaseExecutionSettings,
	createCoinbaseAuthorization,
	resolveCoinbaseSettings,
} from "./coinbase-execution.js";
import type { AgentConfiguration } from "./configuration.js";
import { perpProductForSignal } from "./hyperliquid-control.js";
import {
	fetchHyperliquidAccountState,
	fetchHyperliquidFundingHistory,
	fetchHyperliquidL1OrderBook,
	fundingRatesForCandles,
	hyperliquidCoin,
} from "./hyperliquid-execution.js";
import type { HyperliquidExecutionSettings } from "./hyperliquid-settings.js";
import { resolveHyperliquidSettings } from "./hyperliquid-settings.js";
import { guardExecutionPrice } from "./execution-price-guard.js";
import { fetchExecutionQuote, fetchMarketSnapshot } from "./market-service.js";
import type { TradingEnv } from "./trading-agent.js";
import type {
	CycleArtifacts,
	ExecutionAuthorization,
	MarketSnapshot,
	OrderSubmission,
	TradingCycleEffects,
} from "./types.js";
import {
	authorizationWorkflowError,
	reconciliationWorkflowError,
} from "./workflow-errors.js";

const authenticationError = authorizationWorkflowError;
const reconciliationError = (retryable = true): WorkflowError =>
	reconciliationWorkflowError("RECONCILIATION_FAILURE", retryable);

export interface TradingEffectsDependencies {
	readonly configuration: AgentConfiguration;
	readonly env: TradingEnv;
	readonly fetch?: typeof fetch;
	readonly agentName: string;
	ensureIntervalSchedule(
		intervalSeconds: number,
	): Promise<{ readonly time: number }>;
	removeIntervalSchedule(): Promise<void>;
	/** Alarme ponctuelle de retry marché (models/market-retry-schedule.md §3). */
	scheduleRetry?(at: number, attempt: number): Promise<void>;
	/**
	 * Producteur SHADOW (models/ai-trend-signal.md §3-4) : appelé après un
	 * fetch marché réussi ; fire-and-forget, n'impacte jamais la phase
	 * machine ni son résultat.
	 */
	onMarketDataFetched?(
		configuration: AgentConfiguration,
		triggeredAt: number,
		snapshot: MarketSnapshot,
	): void;
	checkpoint(artifacts: CycleArtifacts): Promise<Result<void, WorkflowError>>;
	readonly persistMachine: TradingCycleEffects["persistMachine"];
	persistOrderIntent(
		cycleId: string,
		intent: OrderIntent,
	): Promise<Result<void, WorkflowError>>;
	submitPaperOrder(
		intent: OrderIntent,
		marketPrice: number,
		portfolio: PaperPortfolio,
		executedAt: number,
		configuration: AgentConfiguration,
		artifacts?: CycleArtifacts,
	): Promise<OrderSubmission>;
	readonly settlePassiveBeforeDecision?: TradingCycleEffects["settlePassiveBeforeDecision"];
	readonly cancelPassiveOrder?: TradingCycleEffects["cancelCurrentEffect"];
	submitLiveOrder(
		settings: CoinbaseExecutionSettings,
		intent: OrderIntent,
		riskDecision: Extract<RiskDecision, { readonly status: "APPROVED" }>,
		authorization: ExecutionAuthorization,
	): Promise<OrderSubmission>;
	reconcilePaperOrder(
		intent: OrderIntent,
	): Promise<Result<OrderSubmission, WorkflowError>>;
	reconcileLiveOrder(
		settings: CoinbaseExecutionSettings,
		intent: OrderIntent,
		riskDecision: Extract<RiskDecision, { readonly status: "APPROVED" }>,
		portfolio: PaperPortfolio,
	): Promise<Result<OrderSubmission, WorkflowError>>;
	submitPerpOrder(
		settings: HyperliquidExecutionSettings,
		intent: OrderIntent,
		riskDecision: Extract<RiskDecision, { readonly status: "APPROVED" }>,
		marketPrice: number,
	): Promise<OrderSubmission>;
	reconcilePerpOrder(
		settings: HyperliquidExecutionSettings,
		intent: OrderIntent,
	): Promise<Result<OrderSubmission, WorkflowError>>;
	readonly persistCycle: TradingCycleEffects["persistCycle"];
	loadKnownProtectiveOrderIds(): Result<readonly string[], WorkflowError>;
	getKillContext(): {
		readonly killRequestId: string;
		readonly permissions: ControlPermissions;
	} | null;
	applyKilledAccount(account: CoinbaseAccountSnapshot): void;
}

export const createTradingCycleEffects = (
	deps: TradingEffectsDependencies,
): TradingCycleEffects => {
	const deferredPaper = deps.configuration.executionMode === "paper" &&
		deps.configuration.passiveExecution === "NEXT_PRIMARY_CLOSE";
	const liveSettings =
		deps.configuration.executionMode === "live"
			? resolveCoinbaseSettings(deps.env)
			: null;
	const perpSettings =
		deps.configuration.executionMode === "perp"
			? resolveHyperliquidSettings(deps.env)
			: null;
	return {
		...(deferredPaper && deps.settlePassiveBeforeDecision !== undefined
			? { settlePassiveBeforeDecision: deps.settlePassiveBeforeDecision }
			: {}),
		reconcileAccount: async (portfolio, observedAt) => {
			if (deps.configuration.executionMode === "paper") {
				return ok({
					snapshotId: `paper:${deps.agentName}:${observedAt}`,
					observedAt,
					portfolio,
					accountEquity:
						portfolio.cash +
						portfolio.positionQuantity * portfolio.averagePrice,
					otherExposureNotional: 0,
				});
			}
			if (deps.configuration.executionMode === "perp") {
				// Perp : l'accountValue réel (clearinghouseState) alimente
				// l'ancrage journalier UTC existant — dailyPnl devient réel.
				if (perpSettings === null || !perpSettings.ok) {
					return err(reconciliationError(false));
				}
				const account = await fetchHyperliquidAccountState(perpSettings.value, {
					...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
				});
				if (account === null) {
					return err(reconciliationError(false));
				}
				return ok({
					snapshotId: `perp:${deps.agentName}:${observedAt}`,
					observedAt,
					portfolio,
					accountEquity: account.accountValue,
					otherExposureNotional: account.totalRawUsd,
				});
			}
			if (liveSettings === null || !liveSettings.ok) {
				return err(reconciliationError(false));
			}
			const knownProtectiveOrderIds = deps.loadKnownProtectiveOrderIds();
			if (!knownProtectiveOrderIds.ok) {
				return err(reconciliationError(false));
			}
			return reconcileCoinbaseOwnedAccount(
				liveSettings.value,
				deps.configuration.productId,
				knownProtectiveOrderIds.value,
			);
		},
		fetchMarketData: async (config, triggeredAt) => {
			const snapshot = await fetchMarketSnapshot(
				deps.env.MARKET_DATA,
				deps.env.INTERNAL_SERVICE_TOKEN,
				config,
				triggeredAt,
			);
			if (snapshot.ok) {
				deps.onMarketDataFetched?.(config, triggeredAt, snapshot.value);
			}
			return snapshot;
		},
		// Couture funding (models/funding-rate-strategy.md §3) : fournie
		// uniquement en mode perp avec réglages résolus (première porte) ;
		// la deuxième porte (mode + stratégie configurée) vit dans
		// l'interpréteur. Absence de l'effet ⇒ zéro fetch pour les modes
		// spot et pour les instances perp héritées (C2/C3).
		...(perpSettings?.ok
			? {
					fetchFundingData: async (
						config: AgentConfiguration,
						candles: readonly Candle[],
					): Promise<readonly number[] | null> => {
						const coin = hyperliquidCoin(
							perpProductForSignal(config.productId) ?? "",
						);
						if (coin === null || candles.length === 0) return null;
						const suffix = candles.slice(-FUNDING_AVG_PERIOD);
						const firstStart = suffix[0]?.start;
						if (firstStart === undefined) return null;
						const samples = await fetchHyperliquidFundingHistory(
							perpSettings.value,
							{ coin, startTime: firstStart },
							{ ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }) },
						);
						if (samples === null) return null;
						return fundingRatesForCandles(suffix, samples);
					},
					fetchOrderBook: async (config: AgentConfiguration) => {
						const coin = hyperliquidCoin(
							perpProductForSignal(config.productId) ?? "",
						);
						if (coin === null) return null;
						return fetchHyperliquidL1OrderBook(perpSettings.value, coin, {
							...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
						});
					},
				}
			: {}),
		ensureSchedule: async (intervalSeconds) => {
			try {
				const schedule = await deps.ensureIntervalSchedule(intervalSeconds);
				return ok({ nextWakeAt: schedule.time });
			} catch {
				return err({
					phase: "schedule",
					code: "SCHEDULE_FAILURE",
					retryable: true,
				});
			}
		},
		...(deps.scheduleRetry === undefined
			? {}
			: {
					scheduleRetry: (at: number, attempt: number) =>
						deps.scheduleRetry?.(at, attempt) ?? Promise.resolve(),
				}),
		checkpoint: async (artifacts) => deps.checkpoint(artifacts),
		persistMachine: (nextMachine, settlement) =>
			deps.persistMachine(nextMachine, settlement),
		persistOrderIntent: async (cycleId, intent) =>
			deps.persistOrderIntent(cycleId, intent),
		authorize: async () => {
			if (
				deps.configuration.executionMode === "paper" ||
				deps.configuration.executionMode === "perp"
			) {
				const issuedAt = Date.now();
				return ok({ issuedAt, expiresAt: issuedAt + 60_000 });
			}
			if (liveSettings === null || !liveSettings.ok) {
				return err(authenticationError());
			}
			return createCoinbaseAuthorization(
				liveSettings.value,
				"POST",
				COINBASE_CREATE_ORDER_PATH,
			);
		},
		submitOrder: async (
			intent,
			riskDecision,
			authorization,
			marketPrice,
			portfolio,
			at,
			artifacts,
		) => {
			const isReducing =
				(intent.side === "SELL" &&
					portfolio.positionQuantity > 0 &&
					intent.quantity <= portfolio.positionQuantity + 1e-12) ||
				(intent.side === "BUY" &&
					portfolio.positionQuantity < 0 &&
					intent.quantity <= Math.abs(portfolio.positionQuantity) + 1e-12);
			const skipPaperReducingGuard =
				deps.configuration.executionMode === "paper" && isReducing;
			if (!skipPaperReducingGuard) {
				const quote = await fetchExecutionQuote(
					deps.env.MARKET_DATA,
					deps.env.INTERNAL_SERVICE_TOKEN,
					deps.configuration.productId,
				);
				const guarded = guardExecutionPrice({
					productId: deps.configuration.productId,
					decisionPrice: marketPrice,
					quote,
					maxDivergenceBps:
						deps.configuration.executionPriceMaxDivergenceBps ??
						EXECUTION_PRICE_MAX_DIVERGENCE_BPS,
				});
				if (!guarded.ok) return { status: "REJECTED", error: guarded.error };
			}
			if (deps.configuration.executionMode === "paper") {
				return deps.submitPaperOrder(
					intent,
					marketPrice,
					portfolio,
					at,
					deps.configuration,
					...(deferredPaper ? [artifacts] as const : []),
				);
			}
			if (deps.configuration.executionMode === "perp") {
				if (perpSettings === null || !perpSettings.ok) {
					return {
						status: "REJECTED",
						error: authenticationError(),
					};
				}
				return deps.submitPerpOrder(
					perpSettings.value,
					intent,
					riskDecision,
					marketPrice,
				);
			}
			if (liveSettings === null || !liveSettings.ok) {
				return {
					status: "REJECTED",
					error: authenticationError(),
				};
			}
			return deps.submitLiveOrder(
				liveSettings.value,
				intent,
				riskDecision,
				authorization,
			);
		},
		reconcileOrder: async (intent, riskDecision, portfolio) => {
			if (deps.configuration.executionMode === "paper") {
				return deps.reconcilePaperOrder(intent);
			}
			if (deps.configuration.executionMode === "perp") {
				if (perpSettings === null || !perpSettings.ok) {
					return err(reconciliationError());
				}
				return deps.reconcilePerpOrder(perpSettings.value, intent);
			}
			if (liveSettings === null || !liveSettings.ok) {
				return err(reconciliationError());
			}
			return deps.reconcileLiveOrder(
				liveSettings.value,
				intent,
				riskDecision,
				portfolio,
			);
		},
		cancelCurrentEffect: async (shutdownMode) => {
			try {
				if (deferredPaper) {
					if (!deps.cancelPassiveOrder) {
						return err({ phase: "cancellation", code: "CANCELLATION_FAILURE", retryable: false });
					}
					const cancelled = await deps.cancelPassiveOrder(shutdownMode);
					if (!cancelled.ok) return cancelled;
				}
				await deps.removeIntervalSchedule();
				if (
					shutdownMode === "kill-switch" &&
					deps.configuration.executionMode === "live"
				) {
					const killContext = deps.getKillContext();
					if (
						liveSettings === null ||
						!liveSettings.ok ||
						killContext === null
					) {
						return err({
							phase: "cancellation",
							code: "CANCELLATION_FAILURE",
							retryable: false,
						});
					}
					const killed = await executeCoinbaseKill(
						liveSettings.value,
						deps.configuration.productId,
						killContext.permissions,
						`kill-${killContext.killRequestId}`,
					);
					if (!killed.ok) {
						return err({ ...killed.error, phase: "cancellation" });
					}
					deps.applyKilledAccount(killed.value);
				}
				return ok(undefined);
			} catch {
				return err({
					phase: "cancellation",
					code: "CANCELLATION_FAILURE",
					retryable: false,
				});
			}
		},
		persistCycle: async (cycleArtifacts, nextMachine) =>
			deps.persistCycle(cycleArtifacts, nextMachine),
	};
};
