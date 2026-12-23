import type { PaperStopContinuityPosition as Position } from "./paper-stop-continuity.types.js";

type Revision = 12 | 13;
type Positions = Readonly<Record<string, Position | null>>;
type Product = { productId: string; revision: Revision };
type Slot = Product & { slotAt: number };
type Contact = Readonly<{ fast: number | null; slow: number | null }>;
export type PaperStopCollectorEvent = Readonly<
	{ now: number } & (
		| { type: "START"; public?: true }
		| { type: "STOP" | "RATE_LIMIT" | "RECOVER" | "END" }
		| (Product & { type: "RESERVE_CANDLE" | "RESULT_CANDLE" })
		| {
				type: "PUBLISH";
				revision: Revision;
				positions: Positions;
				fingerprint: string;
		  }
		| (Slot & { type: "RESERVE_L2" | "MISS" | "UNAVAILABLE" })
		| (Slot & { type: "BOOK"; bookAt: number; bid: number; ask: number })
	)
>;
export type PaperStopCollectorState = Readonly<{
	status: "idle" | "running" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "STARTED"
		| "RESERVED"
		| "RECEIVED"
		| "PUBLISHED"
		| "MISSED"
		| "BOOK"
		| "DISCARDED"
		| "RECOVERED"
		| "ENDED"
		| "STOP"
		| "RATE_LIMIT"
		| "LOST"
		| "INVALID_TIME"
		| "INVALID_SEQUENCE"
		| "INVALID_PUBLICATION"
		| "OUTSIDE_WINDOW"
		| "EXPIRED";
	public: boolean;
	startAt: number | null;
	startedAt: number | null;
	lastAt: number | null;
	publishedAt: number | null;
	fingerprint: string | null;
	revision: 0 | Revision;
	positions: Positions;
	contacts: Readonly<Record<string, Contact>>;
	lastBookAt: Readonly<Record<string, number>>;
	lastSlotAt: Readonly<Record<string, number>>;
	received: readonly string[];
	inFlight: readonly Readonly<
		Slot & { kind: "CANDLE" | "L2"; sentAt: number }
	>[];
	totals: Readonly<{
		candles: number;
		reads: number;
		shared: number;
		missed: number;
		books: number;
		discarded: number;
	}>;
}>;
