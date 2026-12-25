import type { PaperStopObserverState } from "./paper-stop-observer.js";

type Header = {
	version: number;
	arm: string;
	configHash: string;
	revision: number;
	closeAt: number;
};
export type StopDepthPocket = Readonly<
	Header & {
		productId: string;
		portfolio: { cash: number; positionQuantity: number; averagePrice: number };
		realizedPnl: number;
		fees: number;
		lastDailyPnl: number;
		lastTradeAt: number | null;
		enteredAt: number | null;
		dailyRiskWindow: { utcDayStart: number; openingEquity: number };
		previousMark: { price: number; candleClosedAt: number };
		protection: {
			side: string;
			averagePrice: number;
			enteredAt: number;
			stopLossPrice: number;
		} | null;
		pending: {
			productId: string;
			side: string;
			type: string;
			quantity: number;
			limitPrice: number | null;
		} | null;
	}
>;
export type StopDepthBook = Readonly<
	Header & {
		pockets: Readonly<Record<string, StopDepthPocket>>;
		equity: Readonly<Record<string, number>>;
		exposure: Readonly<Record<string, number>>;
	}
>;
export type StopDepthExit = Readonly<{
	productId: string;
	side: "LONG";
	enteredAt: number;
	stop: number;
	quantity: number;
	vwap: number;
	receivedAt: number;
}>;
export type StopDepthFill = Readonly<{
	productId: string;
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
type Slot = {
	trialId: string;
	hash: string;
	revision: number;
	productId: string;
	enteredAt: number;
	slotAt: number;
};
export type StopDepthSettlementEvent =
	| {
			type: "PUBLISH";
			trialId: string;
			hash: string;
			publishedAt: number;
			book: StopDepthBook;
	  }
	| (Slot & { type: "BOOK"; raw: unknown; sentAt: number; receivedAt: number })
	| (Slot & { type: "MISS" })
	| { type: "SEAL" }
	| { type: "SETTLED"; fills: readonly StopDepthFill[] }
	| { type: "ADVANCE" }
	| { type: "STEP_VERIFIED"; book: StopDepthBook }
	| { type: "NEXT_VERIFIED"; book: StopDepthBook }
	| {
			type: "FAIL";
			code: "INVALID_JOURNAL" | "INVALID_STEP" | "INVALID_SETTLEMENT";
	  }
	| { type: "HALT" }
	| { type: "RESET" };
export type StopDepthSettlementState = Readonly<{
	status:
		| "idle"
		| "watching"
		| "pricing"
		| "ready"
		| "halted"
		| "advancing"
		| "resumed"
		| "ended"
		| "failed";
	code:
		| "IDLE"
		| "WATCHING"
		| "PRICING"
		| "READY"
		| "ADVANCING"
		| "RESUMED"
		| "ENDED"
		| "HALT"
		| "INCOMPLETE"
		| "INSUFFICIENT_DEPTH"
		| "INVALID_SOURCE"
		| "INVALID_SEQUENCE"
		| "INVALID_BOOK"
		| "INVALID_SETTLEMENT"
		| "INVALID_STEP"
		| "INVALID_JOURNAL";
	trialId: string;
	hash: string;
	revision: number;
	closeAt: number;
	publishedAt: number;
	observers: Readonly<Record<string, PaperStopObserverState>>;
	pockets: Readonly<Record<string, StopDepthPocket>>;
	exits: readonly StopDepthExit[];
	fills: readonly StopDepthFill[];
}>;
