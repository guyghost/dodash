import type { PaperStopContinuityPosition } from "./paper-stop-continuity.types.js";
import type {
	StopInterlockEvent,
	StopInterlockExit,
	StopInterlockState,
} from "./paper-stop-interlock.types.js";
export type StopPortfolioPocket = Readonly<{
	productId: string;
	revision: number;
	closeAt: number;
	positionQuantity: number;
	enteredAt: number | null;
	pending: boolean;
	protection: Readonly<
		PaperStopContinuityPosition & { productId: string }
	> | null;
}>;
export type StopPortfolioBook = Readonly<{
	hash: string;
	revision: number;
	closeAt: number;
	pockets: readonly StopPortfolioPocket[];
}>;
export type StopPortfolioToken = Readonly<{
	trialId: string;
	hash: string;
	revision: number;
	generation: number;
}>;
export type StopPortfolioEvent = Readonly<
	| {
			type: "PUBLISH";
			trialId: string;
			book: StopPortfolioBook;
			publishedAt: number;
	  }
	| { type: "BEGIN" | "HALT"; now: number }
	| Extract<StopInterlockEvent, { type: "BOOK" | "MISS" }>
	| {
			type: "RESULT";
			parent: string;
			book: StopPortfolioBook;
			publishedAt: number;
			token: StopPortfolioToken;
	  }
>;
export type StopPortfolioState = Readonly<{
	status:
		| "idle"
		| "watching"
		| "computing"
		| "accepted"
		| "reconcileRequired"
		| "halted"
		| "failed";
	code:
		| "IDLE"
		| "WATCHING"
		| "COMPUTING"
		| "ACCEPTED"
		| "RECONCILE_REQUIRED"
		| "INSUFFICIENT_DEPTH"
		| "HALTED"
		| "INVALID_SEQUENCE"
		| "INVALID_TIME"
		| "INVALID_BOOK"
		| "INVALID_TOKEN"
		| "INVALID_FRAME";
	trialId: string | null;
	generation: number;
	token: StopPortfolioToken | null;
	book: StopPortfolioBook | null;
	publishedAt: number | null;
	beganAt: number | null;
	locals: Readonly<Record<string, StopInterlockState>>;
	exits: readonly StopInterlockExit[];
	receipts: Readonly<Record<string, string>>;
}>;
