import type { PaperMarketMode } from "./paper-market-execution.js";
import type { PassiveProtectionMode } from "./paper-passive-protection.js";
import type { PaperPositionProtection } from "./paper-position-protection.js";
import type { ReplayDailyRiskMode } from "./paper-replay-daily-risk.js";
import type { ReplayPriorStopMode } from "./paper-replay-prior-stop.js";
export type ParitySignal = {
	strategyId: string;
	side: string;
	confidence: number;
	suggestedSize: number;
	reasonCode: string;
};
export type ParityOrder = {
	clientOrderId: string;
	type: "LIMIT" | "MARKET";
	side: "BUY" | "SELL";
	quantity: number;
	limitPrice: number | null;
};
export type ParitySettlement = {
	clientOrderId: string;
	parentClose: number;
	outcome: "FILLED" | "EXPIRED" | "CANCELLED";
	reason: string | null;
	executedAt: number | null;
	referencePrice: number | null;
	price: number | null;
	quantity: number | null;
	fee: number | null;
	protection: PaperPositionProtection | null;
};
export type ParityRow = {
	/** Diagnostic UTC : premier pas de chaque jour uniquement, sans modifier les traces témoins. */
	dailyOpening?: {
		openingEquity: number;
		beforeRiskPnl: number;
		publishedPnl: number;
		previousMark: { price: number; candleClosedAt: number } | null;
		previousCash: number;
		previousQuantity: number;
	};
	productId: string;
	closeAt: number;
	// Ordre des écritures effectives pendant ce pas (dont MARKET immédiat côté agent).
	settlements: readonly ParitySettlement[];
	// Signaux bruts avant politique. Pas de stratégie lors d'une réduction prioritaire.
	signals: readonly ParitySignal[];
	order: ParityOrder | null;
	admission: "NO_ACTION" | "APPROVED" | "REJECTED";
	rejection: string | null;
	// Supplément réservé (hors position marquée) et échéance de la limite en attente.
	reservation: number;
	dueAt: number | null;
	cash: number;
	positionQuantity: number;
	averagePrice: number;
	equity: number;
	realizedPnl: number;
	dailyPnl: number;
	lastTradeAt: number | null;
	protection: PaperPositionProtection | null;
	// Après ce produit, somme des contributions (réservations incluses), null en mono.
	grossExposure: number | null;
};
export type ParityManifest = {
	priorStop?: { agent: "STOP_FIRST"; replay: ReplayPriorStopMode };
	dailyRisk?: { agent: "PREVIOUS_MARK"; replay: ReplayDailyRiskMode };
	passiveAnchor?: { agent: "SETTLEMENT_CLOSE"; replay: PassiveProtectionMode };
	market?: { agent: "PAPER_WAKE"; replay: PaperMarketMode; wakeOffsetMs: 1 };
	scope: "PRODUCT" | "PORTFOLIO";
	products: readonly string[];
	firstClose: number;
	count: number;
	intervalMs: number;
	initialCapital: number;
	datasetHash: string;
	configHash: string;
	convention: "NEXT_PRIMARY_CLOSE";
	portfolioRisk: { maxGrossExposure: number; maxDailyLoss: number };
};
export type ParityTrace = {
	manifest: ParityManifest;
	version: string;
	rows: readonly ParityRow[];
	orchestration: "INDEPENDENT" | "SYNCHRONIZED" | "SHARED_CASH";
};
export type PaperReplayParityInput = {
	manifest: ParityManifest;
	agent: ParityTrace;
	replay: ParityTrace;
};
export type ParityCode =
	| "INPUT"
	| "COVERAGE"
	| "SIGNAL"
	| "ORDER"
	| "RISK"
	| "RESERVATION"
	| "SETTLEMENT"
	| "MARKET_REFERENCE"
	| "EXECUTION_TIME"
	| "COST"
	| "PROTECTION"
	| "BOOK"
	| "RECOVERY"
	| "UNSUPPORTED_PORTFOLIO";
export type ParityDifference = {
	productId: string;
	closeAt: number;
	phase: "SETTLEMENT" | "DECISION" | "ADMISSION" | "BOOK";
	code: ParityCode;
	field: string;
	agent: unknown;
	replay: unknown;
	delta: number | null;
};
export type ParityTotals = {
	orders: number;
	rejected: number;
	filled: number;
	expired: number;
	cancelled: number;
	marketFills: number;
	fees: number;
	cash: number | null;
	equity: number | null;
	pnl: number | null;
	realizedPnl: number | null;
};
export type ParitySummary = {
	compared: number;
	divergentRows: number;
	counts: Partial<Record<ParityCode, number>>;
	first: ParityDifference | null;
	firstByCode: Partial<Record<ParityCode, ParityDifference>>;
	agent: ParityTotals;
	replay: ParityTotals;
};
export type PaperReplayParityReport = ParitySummary & {
	status: "MATCH" | "INCOMPLETE" | "DIVERGENT";
	manifest: ParityManifest;
	versions: { agent: string; replay: string };
	expected: number;
	issues: Partial<Record<ParityCode, number>>;
	examples: readonly string[];
	byProduct: Record<string, ParitySummary>;
};
