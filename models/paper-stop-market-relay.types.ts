import type { ContinuousSeries } from "./paper-abc-continuous.types.js";
import type {
	StopDepthBook,
	StopDepthExit,
	StopDepthFill,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import type { PaperStopObserverState } from "./paper-stop-observer.js";
export type StopMarketRelayBook = StopDepthBook &
	Readonly<{
		candles: Readonly<Record<string, ContinuousSeries["candles"]>>;
		pockets: Readonly<
			Record<string, StopDepthPocket & { previousIndicators: unknown }>
		>;
	}>;
export type StopMarketRelayStep = Readonly<{
	book: StopMarketRelayBook;
	decisions: readonly unknown[];
	operations: readonly unknown[];
	omissions: readonly unknown[];
}>;
export type StopMarketRelayToken = Readonly<{
	sessionId: string;
	revision: number;
	generation: number;
	parentHash: string;
	connectorHash: string;
}>;
export type StopMarketRelaySlot = Readonly<{
	productId: string;
	enteredAt: number;
	slotAt: number;
	generation: number;
	revision: number;
	parentHash: string;
}>;
type Failure =
	| "INVALID_SOURCE"
	| "INVALID_BOOK"
	| "INVALID_TIME"
	| "INVALID_SEQUENCE"
	| "INVALID_SETTLEMENT"
	| "INVALID_STEP"
	| "INVALID_JOURNAL"
	| "EXPIRED"
	| "MISMATCH";
export type StopMarketRelayEvent = Readonly<
	{ now: number } & (
		| {
				type: "START";
				sessionId: string;
				step: StopMarketRelayStep;
				hash: string;
				sourceHash: string;
				traceHash: string;
				checkpointHash: string;
		  }
		| ({ type: "RESERVE" } & StopMarketRelaySlot)
		| ({ type: "MISS" } & StopMarketRelaySlot)
		| ({
				type: "BOOK";
				raw: unknown;
				sentAt: number;
				receivedAt: number;
				fill: StopDepthFill | null;
		  } & StopMarketRelaySlot)
		| { type: "BEGIN"; connectorHash: string }
		| {
				type: "RESULT";
				token: StopMarketRelayToken;
				step: StopMarketRelayStep;
				hash: string;
		  }
		| {
				type: "PUBLISH";
				token: StopMarketRelayToken;
				book: StopMarketRelayBook;
				hash: string;
		  }
		| { type: "VERIFIED"; hash: string }
		| { type: "STOP" | "RECOVER" | "RESET" }
		| { type: "FAIL"; code: Failure }
	)
>;
export type StopMarketRelayState = Readonly<{
	status:
		| "idle"
		| "watching"
		| "computing"
		| "ready"
		| "verifying"
		| "ended"
		| "failed"
		| "halted";
	code:
		| Failure
		| "IDLE"
		| "STARTED"
		| "RESERVED"
		| "BOOK"
		| "SOLD"
		| "BEGUN"
		| "READY"
		| "PUBLISHED"
		| "MATCH"
		| "STOP"
		| "UNCERTAIN"
		| "INCOMPLETE"
		| "INSUFFICIENT_DEPTH"
		| "UNSUPPORTED_BOOK"
		| "CONFLICT";
	sessionId: string;
	book: StopMarketRelayBook | null;
	hash: string;
	generation: number;
	revision: number;
	closeAt: number;
	publishedAt: number;
	lastAt: number;
	nextAt: number | null;
	observer: PaperStopObserverState | null;
	inFlight: (StopMarketRelaySlot & { reservedAt: number }) | null;
	token: StopMarketRelayToken | null;
	exit: StopDepthExit | null;
	fill: StopDepthFill | null;
	settledBook: StopMarketRelayBook | null;
	candidate: StopMarketRelayStep | null;
	candidateHash: string | null;
	rejected: boolean;
}>;
