import type {
	PaperStopObserverContact,
	PaperStopObserverPosition,
} from "./paper-stop-observer.js";

export type PaperStopContinuityPosition = Omit<
	PaperStopObserverPosition,
	"productId" | "publishedAt"
>;
type Identity = { productId: string; revision: number };
export type PaperStopContinuityEvent =
	| (Identity & {
			type: "PUBLISH";
			closeAt: number;
			publishedAt: number;
			position: PaperStopContinuityPosition | null;
	  })
	| (Identity & {
			type: "BOOK";
			slotAt: number;
			raw: unknown;
			sentAt: number;
			receivedAt: number;
	  })
	| (Identity & { type: "MISS"; slotAt: number })
	| { type: "HALT" }
	| { type: "RESET" };
export type PaperStopContinuityTrack = Readonly<{
	samples: number;
	misses: number;
	nextAt: number | null;
	contact:
		| (PaperStopObserverContact & Readonly<{ stop: number; revision: number }>)
		| null;
}>;
export type PaperStopContinuityFailure =
	| "INVALID_SEQUENCE"
	| "IDENTITY_MISMATCH"
	| "INVALID_REVISION"
	| "INVALID_TIME"
	| "INVALID_POSITION"
	| "INVALID_STOP"
	| "INVALID_SLOT"
	| "NUMERIC_RANGE";
export type PaperStopContinuityState = Readonly<{
	productId: string;
	status: "idle" | "watching" | "flat" | "failed" | "halted";
	code:
		| "IDLE"
		| "WATCHING"
		| "FLAT"
		| "HALTED"
		| "CONTACT"
		| "MISSED"
		| "MISSING_PUBLICATION"
		| "EXHAUSTED"
		| PaperStopContinuityFailure;
	revision: number;
	closeAt: number | null;
	publishedAt: number | null;
	endAt: number | null;
	position: PaperStopContinuityPosition | null;
	lastAt: number | null;
	lastBookAt: number | null;
	missingPublication: boolean;
	fast: PaperStopContinuityTrack;
	slow: PaperStopContinuityTrack;
}>;
