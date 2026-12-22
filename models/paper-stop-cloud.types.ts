import type {
	PaperStopContinuityEvent,
	PaperStopContinuityPosition,
	PaperStopContinuityState,
	PaperStopContinuityTrack,
} from "./paper-stop-continuity.types.js";

type Session = { sessionId: string; productId: string };
type Slot = { slotAt: number; revision: number };
export type PaperStopCloudEvent =
	| { type: "RESET" }
	| (Session &
			Extract<PaperStopContinuityEvent, { type: "PUBLISH" | "BOOK" | "MISS" }>)
	| (Session & Slot & { type: "RESERVE" })
	| (Session & Slot & { type: "UNAVAILABLE" })
	| (Session & {
			type: "STOP" | "RATE_LIMIT" | "RECOVER" | "END";
			now: number;
	  });

type Reservation = Readonly<Slot & { key: string }>;
type Closed = Readonly<{
	position: PaperStopContinuityPosition;
	fast: PaperStopContinuityTrack;
	slow: PaperStopContinuityTrack;
	attempts: number;
	sharedAttempts: number;
}>;
export type PaperStopCloudState = Readonly<
	Session & {
		status:
			| "idle"
			| "flat"
			| "watching"
			| "pending"
			| "failed"
			| "halted"
			| "ended";
		code:
			| PaperStopContinuityState["code"]
			| "RESERVED"
			| "RECOVERED"
			| "LOST"
			| "STOPPED"
			| "RATE_LIMIT"
			| "ENDED"
			| "INVALID_BOOK"
			| "INVALID_BUDGET"
			| "SESSION_USED"
			| "RESET";
		relay: PaperStopContinuityState;
		pending: Reservation | null;
		invalidated: readonly Reservation[];
		closed: readonly Closed[];
		attempts: number;
		sharedAttempts: number;
		lastAt: number | null;
		used: boolean;
	}
>;
