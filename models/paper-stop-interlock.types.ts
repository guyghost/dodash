import type {
	PaperStopContinuityPosition as Position,
	PaperStopContinuityState as Relay,
	PaperStopContinuityEvent as RelayEvent,
} from "./paper-stop-continuity.types.js";

type Publication = Extract<RelayEvent, { type: "PUBLISH" }>;
export type StopInterlockToken = Readonly<{
	revision: number;
	generation: number;
}>;
export type StopInterlockEvent = Readonly<
	| Publication
	| { type: "BEGIN" | "HALT"; now: number }
	| (Extract<RelayEvent, { type: "BOOK" | "MISS" }> & { generation: number })
	| (Omit<Publication, "type"> & { type: "RESULT"; token: StopInterlockToken })
>;
export type StopInterlockExit = Readonly<
	Position &
		StopInterlockToken & {
			productId: string;
			slotAt: number;
			bookAt: number;
			receivedAt: number;
			vwap: number;
		}
>;
export type StopInterlockState = Readonly<{
	status:
		| "idle"
		| "watching"
		| "computing"
		| "closed"
		| "flat"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "WATCHING"
		| "COMPUTING"
		| "MISSED"
		| "CLOSED"
		| "FLAT"
		| "HALTED"
		| "INSUFFICIENT_DEPTH"
		| "INVALID_TIME"
		| "INVALID_SEQUENCE"
		| "INVALID_TOKEN"
		| "INVALID_GENERATION"
		| "INVALID_PUBLICATION"
		| "INVALID_FRAME";
	generation: number;
	token: StopInterlockToken | null;
	relay: Relay | null;
	position: Position | null;
	lastAt: number | null;
	exit: StopInterlockExit | null;
}>;
