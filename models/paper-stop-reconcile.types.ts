import type { StopInterlockExit } from "./paper-stop-interlock.types.js";

type Id = "crossing" | "control";
export type StopReconciliationSol = Readonly<{
	cash: number;
	positionQuantity: number;
	averagePrice: number;
	realizedPnl: number;
	fees: number;
	lastTradeAt: number;
	lastDailyPnl: number;
	openingEquity: number;
	mark: number;
}>;
export type StopReconciliationBroker = Readonly<{
	side: "SELL";
	quantity: number;
	price: number;
	fee: number;
	cash: number;
	realizedPnl: number;
	fees: number;
	lastTradeAt: number;
	lastDailyPnl: number;
	equity: number;
}>;
export type StopReconciliationEvent = Readonly<
	| {
			type: "RECONCILE";
			id: Id;
			hash12: string;
			hash13: string;
			exit: StopInterlockExit | null;
			sol12: StopReconciliationSol;
			sol13: StopReconciliationSol;
			broker: StopReconciliationBroker | null;
			settledHash: string;
	  }
	| {
			type: "RESUME";
			id: Id;
			parent: string;
			revision: 14;
			closeAt: number;
			products: readonly string[];
			snapshotHash: string;
	  }
	| { type: "HALT" | "FAIL" }
>;
export type StopReconciliationState = Readonly<{
	status: "idle" | "settled" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "SETTLED"
		| "ENDED"
		| "HALTED"
		| "FAIL"
		| "INVALID_SEQUENCE"
		| "INVALID_SNAPSHOT"
		| "INVALID_EXIT"
		| "INVALID_SETTLEMENT"
		| "INVALID_RESUME"
		| "DUPLICATE"
		| "CONFLICT";
	id: Id | null;
	exit: StopInterlockExit | null;
	settledHash: string | null;
	sol: StopReconciliationSol | null;
	revision: 0 | 13 | 14;
	snapshotHash: string | null;
	proof: Extract<StopReconciliationEvent, { type: "RECONCILE" }> | null;
}>;
