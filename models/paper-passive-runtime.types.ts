import type {
	PassiveObservation,
	PassiveOrder,
	PassiveResolution,
} from "./paper-passive-order.js";
export type PassiveExposureInput = {
	currentQuantity: number;
	projectedQuantity: number;
	mark: number;
	limitPrice: number;
};
export type PassiveReservation = {
	current: number;
	contribution: number;
	additional: number;
};
export type PassiveBook = {
	cash: number;
	positionQuantity: number;
	averagePrice: number;
};
export type PassiveAdmissionInput = {
	session: string;
	cycleId: string;
	decisionId: string;
	order: PassiveOrder;
	portfolio: PassiveBook;
	mark: number;
	makerFeeBps: number;
	feeBps: number;
	slippageBps: number;
	approved: boolean;
	canTrade: boolean;
	availableExposure: number;
	pending: boolean;
	allowShort: boolean;
};
export type PassiveAdmission =
	| { ok: true; reservation: PassiveReservation }
	| {
			ok: false;
			reason:
				| "INVALID_RESERVATION"
				| "PENDING_ORDER_EXISTS"
				| "INVALID_ORDER"
				| "INVALID_TIME"
				| "INVALID_LIMIT_PRICE"
				| "MISSING_PRIOR_STOP";
	  };
export type PassiveProof = {
	session: string;
	cycleId: string;
	productId: string;
	side: "BUY" | "SELL";
	fill: {
		clientOrderId: string;
		fillId: string;
		exchangeOrderId: string;
		quantity: number;
		price: number;
		fee: number;
		executedAt: number;
	};
	portfolio: PassiveBook;
};
export type PassiveSettlementInput = {
	admission: PassiveAdmissionInput;
	proof: PassiveProof;
	expectedPortfolio: PassiveBook;
};
export type PassiveSettlementVerdict =
	{ ok: true } | { ok: false; reason: "INVALID_FILL_PROOF" };
export type PassiveControl =
	"STOP_REQUESTED" | "KILL_SWITCH_ENGAGED" | "PERMISSION_REVOKED";
export type PassiveRuntimeEvent =
	| {
			type: "CANDLE_OBSERVED";
			observation: PassiveObservation;
			observedAt: number;
	  }
	| {
			type: "FILL_CONFIRMED";
			proof: PassiveProof;
			expectedPortfolio: PassiveBook;
	  }
	| { type: "STOP_REQUESTED" | "KILL_SWITCH_ENGAGED"; canControl: boolean }
	| {
			type:
				| "PERMISSION_REVOKED"
				| "OUTCOME_UNKNOWN"
				| "RESTORED"
				| "RECONCILIATION_FAILED"
				| "PENDING_CONFIRMED"
				| "RESET"
				| "RECOVERY_CONFIRMED"
				| "FILL_REJECTED";
	  };
export type PassiveRuntimeContext = {
	admission: PassiveAdmissionInput;
	resolution: PassiveResolution | null;
	control: PassiveControl | null;
	recovered: boolean;
};
