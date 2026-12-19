import type { AllocationDecision, OrderBookTop } from "@dodash/allocator";
import type {
	Candle,
	Fill,
	OrderIntent,
	ProductId,
	Result,
	Signal,
	Timeframe,
} from "@dodash/domain";
import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import type {
	BreakoutDiagnostic,
	DailyRiskWindow,
	PaperValuationMark,
	PaperPositionProtection,
	ShutdownMode,
	WorkflowError,
} from "@dodash/models";
import type { PaperPortfolio } from "@dodash/paper-execution";
import type { RiskDecision } from "@dodash/risk";

import type { AgentConfiguration } from "./configuration.js";
import type { PersistedTradingMachine, TradingMachineSession } from "./machine-session.js";

export interface MarketSnapshot {
	readonly productId: ProductId;
	readonly timeframe: Timeframe;
	readonly candles: readonly Candle[];
	/** models/market-source-failover.md : le snapshot porte sa source, unique pour tout le cycle. */
	readonly source: "coinbase" | "hyperliquid" | "dydx";
	readonly cached: boolean;
	/** Missing only on artifacts written before DAO #62. */
	readonly valuationMark?: PaperValuationMark;
}

export interface CycleExecution {
	readonly exchangeOrderId: string;
	readonly fill: Fill | null;
	readonly protectiveOrderId?: string;
}

export interface AccountReconciliation {
	readonly snapshotId: string;
	readonly observedAt: number;
	readonly portfolio: PaperPortfolio;
	readonly accountEquity: number;
	readonly otherExposureNotional: number;
}

/**
 * Échéance de retry marché persistée (models/market-retry-schedule.md §3) :
 * écrite par checkpoint avant la programmation de l'alarme ponctuelle.
 */
export interface MarketRetryCheckpoint {
	readonly attempt: number;
	readonly nextRetryAt: number;
	readonly deadlineAt: number;
	readonly errorCode: string | null;
}

export interface CycleArtifacts {
	readonly passiveExecution?: "IMMEDIATE" | "NEXT_PRIMARY_CLOSE";
	readonly paperProtection?: PaperPositionProtection | null;
	readonly cycleId: string;
	readonly triggeredAt: number;
	readonly marketRetry?: MarketRetryCheckpoint;
	readonly market?: MarketSnapshot;
	readonly indicators?: IndicatorSnapshot;
	readonly signals?: readonly Signal[];
	readonly allocation?: AllocationDecision;
	readonly risk?: RiskDecision;
	readonly order?: OrderIntent;
	readonly execution?: CycleExecution;
}

export interface ExecutionAuthorization {
	readonly issuedAt: number;
	readonly expiresAt: number;
	readonly credential?: unknown;
}

export type PassiveWake =
	| { readonly kind: "WAIT" }
	| {
			readonly kind: "READY";
			readonly portfolio: PaperPortfolio;
			readonly lastTradeAt: number | null;
			readonly paperProtection: PaperPositionProtection | null;
			readonly dailyRiskWindow: DailyRiskWindow | null;
			readonly dailyPnl: number;
			readonly revision: number;
			readonly reduction?: OrderIntent;
	  };

export type OrderSubmission =
	| { readonly status: "LIMIT_ACCEPTED" }
	| {
			readonly status: "CONFIRMED";
			readonly exchangeOrderId: string;
			readonly portfolio: PaperPortfolio;
			readonly fill: Fill | null;
			readonly realizedPnl?: number | null;
			readonly protectiveOrderId?: string;
			readonly accountEquity?: number;
			readonly otherExposureNotional?: number;
			readonly observedAt?: number;
	  }
	| {
			readonly status: "PROTECTION_FAILED";
			readonly exchangeOrderId: string | null;
			readonly portfolio: PaperPortfolio;
			readonly fill: Fill | null;
			readonly protectiveOrderId?: string;
			readonly accountEquity: number;
			readonly otherExposureNotional: number;
			readonly observedAt: number;
			readonly error: WorkflowError;
	  }
	| {
			readonly status: "TERMINAL_FAILED";
			readonly exchangeOrderId: string | null;
			readonly fill: Fill | null;
			readonly error: WorkflowError;
	  }
	| {
			readonly status: "NO_SELL_NEEDED";
			readonly portfolio: PaperPortfolio;
			readonly accountEquity: number;
			readonly otherExposureNotional: number;
			readonly observedAt: number;
	  }
	| { readonly status: "REJECTED"; readonly error: WorkflowError }
	| {
			readonly status: "UNKNOWN";
			readonly exchangeOrderId?: string;
			readonly error: WorkflowError;
	  };

/**
 * Décision d'admission consolidée (models/multi-product-portfolio.md §9.3) :
 * produite par la garde de `multiProductPortfolioMachine` (INV-P5) — les
 * effets ne font que transporter la proposition, ils ne décident jamais.
 */
export interface PortfolioAdmissionDecision {
	readonly approved: boolean;
	readonly reasonCode: string | null;
}

/** Solde absolu de l'ordre paper confirmé, à enregistrer avec la machine. */
export interface PaperSettlement {
	readonly portfolio: PaperPortfolio;
	readonly lastTradeAt: number;
}

export interface TradingCycleEffects {
	reconcileAccount(
		portfolio: PaperPortfolio,
		observedAt: number,
	): Promise<Result<AccountReconciliation, WorkflowError>>;
	fetchMarketData(
		configuration: AgentConfiguration,
		triggeredAt: number,
	): Promise<Result<MarketSnapshot, WorkflowError>>;
	/**
	 * Couture funding optionnelle (models/funding-rate-strategy.md §3) :
	 * taux alignés par suffixe sur les bougies passées, ou null si
	 * indisponible — jamais d'exception, jamais de zéro substitué.
	 * Câblée uniquement en mode perp avec réglages résolus (INV-F2, C3).
	 */
	fetchFundingData?(
		configuration: AgentConfiguration,
		candles: readonly Candle[],
	): Promise<readonly number[] | null>;
	/**
	 * Lecture L1 optionnelle pour l'exécution LIMIT_PASSIVE et la garde de spread
	 * (models/dynamic-risk-limit-exec.md). Retourne null en cas d'indisponibilité
	 * sans bloquer le repli sur MARKET.
	 */
	fetchOrderBook?(
		configuration: AgentConfiguration,
	): Promise<OrderBookTop | null>;
	ensureSchedule(
		intervalSeconds: number,
	): Promise<Result<{ readonly nextWakeAt: number }, WorkflowError>>;
	/**
	 * Alarme ponctuelle de retry marché (models/market-retry-schedule.md §3),
	 * programmée après le checkpoint de l'échéance. Absente en test : le
	 * cycle reste en `retryingMarketData` jusqu'au prochain réveil.
	 */
	scheduleRetry?(at: number, attempt: number): Promise<void>;
	checkpoint(artifacts: CycleArtifacts): Promise<Result<void, WorkflowError>>;
	persistMachine(
		machine: PersistedTradingMachine,
		settlement?: PaperSettlement,
	): Promise<void>;
	persistOrderIntent(
		cycleId: string,
		intent: OrderIntent,
	): Promise<Result<void, WorkflowError>>;
	authorize(
		intent: OrderIntent,
	): Promise<Result<ExecutionAuthorization, WorkflowError>>;
	submitOrder(
		intent: OrderIntent,
		riskDecision: Extract<RiskDecision, { readonly status: "APPROVED" }>,
		authorization: ExecutionAuthorization,
		marketPrice: number,
		portfolio: PaperPortfolio,
		triggeredAt: number,
		artifacts?: CycleArtifacts,
	): Promise<OrderSubmission>;
	settlePassiveBeforeDecision?(
		artifacts: CycleArtifacts,
		evaluatedAt: number,
	): Promise<Result<PassiveWake, WorkflowError>>;
	reconcileOrder(
		intent: OrderIntent,
		riskDecision: Extract<RiskDecision, { readonly status: "APPROVED" }>,
		portfolio: PaperPortfolio,
	): Promise<Result<OrderSubmission, WorkflowError>>;
	cancelCurrentEffect(
		shutdownMode: ShutdownMode,
	): Promise<Result<void, WorkflowError>>;
	persistCycle(
		artifacts: CycleArtifacts | null,
		machine: PersistedTradingMachine,
	): Promise<Result<PaperSettlement | undefined, WorkflowError>>;
	/**
	 * Couture portefeuille optionnelle (models/multi-product-portfolio.md
	 * §9.3) : consultée en phase `checkingRisk` après un `checkRisk` local
	 * approuvé, avec l'exposition brute projetée du produit. Absente en
	 * mono-produit — comportement strictement identique (C2). La décision
	 * consolidée vient de la machine §5 ; `RISK_APPROVED` n'est émis que
	 * sur `approved`.
	 */
	proposePortfolioRisk?(
		productId: string,
		proposedGrossExposure: number,
		positionChange?: { readonly currentQuantity: number; readonly projectedQuantity: number },
	): Promise<PortfolioAdmissionDecision>;
}

export interface RunTradingCycleInput {
	readonly breakoutDiagnostic?: BreakoutDiagnostic;
	readonly session?: TradingMachineSession;
	readonly agentId: string;
	readonly configuration: AgentConfiguration;
	readonly machine: PersistedTradingMachine;
	readonly artifacts: CycleArtifacts | null;
	readonly previousIndicators: IndicatorSnapshot | null;
	readonly leaderIndicators?: IndicatorSnapshot | null;
	readonly portfolio: PaperPortfolio;
	readonly dailyPnl: number;
	readonly dailyRiskWindow?: DailyRiskWindow | null;
	readonly lastTradeAt: number | null;
	readonly triggeredAt: number;
	readonly cycleId: string;
	readonly triggerAlarm: boolean;
	readonly effects: TradingCycleEffects;
	/** Horloge injectée pour les retries et la fraîcheur marché ; `Date.now` par défaut. */
	readonly now?: () => number;
}

export interface RunTradingCycleResult {
	readonly machine: PersistedTradingMachine;
	readonly artifacts: CycleArtifacts | null;
	readonly previousIndicators: IndicatorSnapshot | null;
	readonly portfolio: PaperPortfolio;
	readonly dailyRiskWindow: DailyRiskWindow | null;
	readonly dailyPnl: number;
	readonly accountEquity: number | null;
	readonly otherExposureNotional: number;
}
