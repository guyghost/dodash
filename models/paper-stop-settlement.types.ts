import type { StopInterlockExit } from "./paper-stop-interlock.types.js";
export type StopSettlementId = "control" | "eth" | "xrp" | "both" | "shallow";
export type StopSettlementTotals = Readonly<{
	cash: number;
	equity: number;
	realizedPnl: number;
	fees: number;
	dailyPnl: number;
	exposure: number;
}>;
export type StopSettlementBalance = Readonly<
	StopSettlementTotals & {
		productId: string;
		positionQuantity: number;
		averagePrice: number;
		enteredAt: number | null;
		stop: number | null;
		mark: number;
		lastTradeAt: number | null;
		openingEquity: number;
	}
>;
export type StopSettlementFill = Readonly<{
	productId: string;
	side: "SELL";
	quantity: number;
	price: number;
	fee: number;
	executedAt: number;
}>;
export type StopSettlementRisk = Readonly<{
	exposure: number;
	dailyPnl: number;
	under: boolean;
	over: boolean;
	loss: boolean;
}>;
export type StopSettlementEvent = Readonly<
	| {
			type: "PREPARE";
			id: StopSettlementId;
			hash15: string;
			hash16: string;
			source: readonly StopSettlementBalance[];
			exits: readonly StopInterlockExit[];
	  }
	| {
			type: "SETTLE";
			balances: readonly StopSettlementBalance[];
			fills: readonly StopSettlementFill[];
	  }
	| { type: "CHECK_RISK"; risk: StopSettlementRisk }
	| { type: "FAIL" | "HALT" }
>;
export type StopSettlementState = Readonly<{
	status: "idle" | "prepared" | "settled" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "PREPARED"
		| "SETTLED"
		| "ENDED"
		| "FAIL"
		| "HALTED"
		| "INSUFFICIENT_DEPTH"
		| "INVALID_SEQUENCE"
		| "INVALID_SOURCE"
		| "INVALID_EXIT"
		| "INVALID_FILL"
		| "INVALID_BALANCE"
		| "INVALID_RISK";
	id: StopSettlementId | null;
	hash15: string | null;
	hash16: string | null;
	source: readonly StopSettlementBalance[];
	exits: readonly StopInterlockExit[];
	balances: readonly StopSettlementBalance[];
	fills: readonly StopSettlementFill[];
	totals: StopSettlementTotals | null;
	risk: StopSettlementRisk | null;
}>;
