import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";

type Slot = { productId: string; slotAt: number };
type Request = Slot & { kind: "CANDLE" | "L2" };
type Positions = Readonly<Record<string, Position | null>>;
type Failure =
	| "INVALID_SOURCE"
	| "INVALID_STEP"
	| "EXPIRED"
	| "INVALID_JOURNAL"
	| "MISMATCH";
export type StopMarketReplayEvent = Readonly<
	{ now: number } & (
		| { type: "START"; public?: true }
		| (Request & { type: "RESERVE" })
		| (Slot & { type: "RESULT"; kind: "CANDLE"; ok: boolean })
		| (Slot & { type: "RESULT"; kind: "L2"; ok: false })
		| (Slot & {
				type: "RESULT";
				kind: "L2";
				ok: true;
				raw: unknown;
				sentAt: number;
				receivedAt: number;
		  })
		| (Slot & { type: "MISS" })
		| { type: "GRID_VERIFIED"; hash: string }
		| {
				type: "PUBLISHED";
				positions: Positions;
				hash: string;
				checkpointHash: string;
				traceHash: string;
		  }
		| { type: "REPLAY_VERIFIED"; resumedHash: string; fullHash: string }
		| { type: "OBSERVATION_ENDED" | "STOP" | "RATE_LIMIT" | "RECOVER" }
		| { type: "FAIL"; code: Failure }
	)
>;
export type StopMarketReplayState = Readonly<{
	status:
		| "idle"
		| "collecting"
		| "computing"
		| "observing"
		| "replaying"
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
		| "OBSERVATION_ENDED"
		| "MATCH"
		| "STOP"
		| "RATE_LIMIT"
		| "LOST";
	public: boolean;
	startAt: number | null;
	closeAt: number | null;
	lastAt: number | null;
	publishedAt: number | null;
	firstSlotAt: number | null;
	sourceHash: string | null;
	bookHash: string | null;
	positions: Positions;
	contacts: Readonly<
		Record<
			string,
			Readonly<{
				slotAt: number;
				receivedAt: number;
				bookAt: number;
				vwap: number | null;
			}>
		>
	>;
	inFlight: readonly Readonly<Request & { sentAt: number }>[];
	received: readonly string[];
	lastBookAt: Readonly<Record<string, number>>;
	lastSlotAt: Readonly<Record<string, number>>;
	candles: number;
	l2: number;
	valid: number;
	missed: number;
	coverage: "COMPLETE" | "PARTIAL" | null;
}>;
