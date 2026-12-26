import type {
	StopDepthBook,
	StopDepthExit,
	StopDepthFill,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import type { PaperStopObserverState } from "./paper-stop-observer.js";

type Candle = { revision: 12 | 13; productId: string };
type Slot = { productId: string; slotAt: number };
type Failure =
	| "INVALID_SOURCE"
	| "INVALID_BOOK"
	| "INVALID_STEP"
	| "INVALID_SETTLEMENT"
	| "INVALID_JOURNAL"
	| "EXPIRED"
	| "MISMATCH";
export type StopMarketWindowEvent = Readonly<
	{ now: number } & (
		| { type: "START"; public?: true }
		| ({ type: "RESERVE" } & Candle)
		| ({ type: "RESULT"; ok: boolean } & Candle)
		| { type: "GRID_VERIFIED"; hash: string }
		| {
				type: "PUBLISHED";
				hash: string;
				traceHash: string;
				checkpointHash: string;
				book: StopDepthBook;
		  }
		| ({ type: "RESERVE_L2" } & Slot)
		| ({
				type: "BOOK";
				raw: unknown;
				sentAt: number;
				receivedAt: number;
		  } & Slot)
		| ({ type: "MISS" } & Slot)
		| { type: "SEAL" }
		| { type: "SETTLED"; fills: readonly StopDepthFill[]; hash: string }
		| { type: "NEXT_GRID_VERIFIED"; hash: string }
		| { type: "ADVANCED"; hash: string }
		| { type: "VERIFIED"; hash: string }
		| { type: "STOP" | "RATE_LIMIT" | "RECOVER" | "RESET" }
		| { type: "FAIL"; code: Failure }
	)
>;
export type StopMarketWindowState = Readonly<{
	status:
		| "idle"
		| "collecting"
		| "computing"
		| "observing"
		| "pricing"
		| "waiting"
		| "advancing"
		| "verifying"
		| "ended"
		| "failed"
		| "halted";
	code:
		| Failure
		| "IDLE"
		| "STARTED"
		| "RESERVED"
		| "RECEIVED"
		| "GRID_VERIFIED"
		| "PUBLISHED"
		| "BOOK"
		| "MISSED"
		| "SEALED"
		| "SETTLED"
		| "NEXT_GRID_VERIFIED"
		| "ADVANCED"
		| "MATCH"
		| "STOP"
		| "RATE_LIMIT"
		| "UNCERTAIN"
		| "INCOMPLETE"
		| "INSUFFICIENT_DEPTH"
		| "UNSUPPORTED_POSITION";
	public: boolean;
	startAt: number | null;
	closeAt: number | null;
	lastAt: number | null;
	publishedAt: number | null;
	firstSlotAt: number | null;
	sourceHash: string | null;
	bookHash: string | null;
	settledHash: string | null;
	nextSourceHash: string | null;
	advancedHash: string | null;
	inFlight: readonly Readonly<{
		kind: "CANDLE" | "L2";
		productId: string;
		revision: 12 | 13;
		slotAt: number;
		reservedAt: number;
	}>[];
	received: readonly string[];
	candles: number;
	l2: number;
	valid: number;
	missed: number;
	pockets: Readonly<Record<string, StopDepthPocket>>;
	observers: Readonly<Record<string, PaperStopObserverState>>;
	exits: readonly StopDepthExit[];
	fills: readonly StopDepthFill[];
}>;
