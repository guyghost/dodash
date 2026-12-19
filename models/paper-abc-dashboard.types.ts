import type { PaperAbcArm } from "./paper-abc-parallel.types.js";
import type {
	ParityRow,
	ParitySettlement,
} from "./paper-replay-parity.types.js";

export type DashboardArm = PaperAbcArm;
export type DashboardProposal = {
	arm: DashboardArm;
	productId: string;
	closeAt: number;
	strategyId: string;
	side: "SELL";
	quantity: number;
};
export type DashboardStrategy = {
	strategyId: string;
	buy: number;
	sell: number;
	hold: number;
	omitted: number;
};
export type DashboardMetrics = {
	capital: number;
	pnl: number;
	realized: number;
	unrealized: number;
	maxDrawdown: number;
	closed: number;
	wins: number;
	winRate: number | null;
	winRateReason: "NO_CLOSED" | null;
	profitFactor: number | null;
	profitFactorReason: "NO_CLOSED" | "NO_LOSSES" | null;
	fees: number;
	slippage: number | null;
	fills: number;
	open: number;
	pending: number;
	reservation: number;
	rejected: number;
	omitted: number;
	strategies: DashboardStrategy[];
};
export type DashboardProduct = DashboardMetrics & {
	productId: string;
	price: number;
	positionQuantity: number;
	averagePrice: number;
	dueAt: number | null;
};
export type DashboardPortfolio = DashboardMetrics & {
	arm: DashboardArm;
	deltaVsA: number;
	products: DashboardProduct[];
};
export type DashboardView = {
	cursor: number;
	closeAt: number;
	stopped: boolean;
	arms: Record<DashboardArm, DashboardPortfolio>;
	curve: Array<{ closeAt: number; A: number; B: number; C: number }>; // capital, one point per batch
	coincidentBC: boolean;
	proposals: DashboardProposal[];
};
export type DashboardResult =
	| { status: "READY"; view: DashboardView }
	| { status: "EMPTY" | "UNSYNCHRONIZED" | "INVALID" };

export type DashboardRow = Pick<
	ParityRow,
	| "productId"
	| "equity"
	| "positionQuantity"
	| "averagePrice"
	| "realizedPnl"
	| "admission"
	| "reservation"
	| "dueAt"
> & {
	signals: readonly { strategyId: string; side: string }[];
	order: Pick<
		NonNullable<ParityRow["order"]>,
		"clientOrderId" | "side" | "quantity"
	> | null;
	settlements: readonly Pick<
		ParitySettlement,
		| "clientOrderId"
		| "parentClose"
		| "outcome"
		| "referencePrice"
		| "price"
		| "quantity"
		| "fee"
	>[];
};
export type DashboardStage = {
	arm: DashboardArm;
	runId: string;
	marketHash: string;
	configHash: string;
	revision: number;
	closeAt: number;
	decisions: readonly DashboardRow[];
	omitted: readonly DashboardProposal[];
};
export type DashboardBatch = {
	closeAt: number;
	marketHash: string;
	prices: Readonly<Record<string, number>>;
	stages: readonly DashboardStage[];
};
export type DashboardManifest = {
	runId: string;
	source: string;
	version: string;
	firstClose: number;
	intervalMs: number;
	count: number;
	products: readonly string[];
	initialUsdPerProduct: number;
	configHashes: Readonly<Record<DashboardArm, string>>;
};
export type DashboardData = {
	manifest: DashboardManifest;
	batches: readonly DashboardBatch[];
	stopped?: boolean;
};
export type DashboardInput = DashboardData & { cursor: number };
