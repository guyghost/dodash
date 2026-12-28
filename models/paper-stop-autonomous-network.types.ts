import type { AutonomousAttempt } from "./paper-stop-autonomous.types.js";

export type AutonomousNetworkHalt =
	"STOP" | "RATE_LIMIT" | "BUDGET" | "WATCH_LOST" | "UNCERTAIN" | "INCOMPLETE";
export type AutonomousNetworkFailure =
	| "INVALID_CONFIG"
	| "INVALID_TIME"
	| "INVALID_SOURCE"
	| "INVALID_JOURNAL"
	| "MISMATCH"
	| "EXPIRED";
export type AutonomousNetworkEvent = Readonly<
	{ now: number } & (
		| {
				type: "OPEN";
				attempt: AutonomousAttempt;
				run: string;
				routeHash: string;
				keyHash: string;
		  }
		| { type: "DISPATCH"; keyHash: string }
		| {
				type: "RESULT";
				keyHash: string;
				routeHash: string;
				sentAt: number;
				skewMs: number;
		  }
		| { type: AutonomousNetworkHalt }
		| { type: "FAIL"; code: AutonomousNetworkFailure }
		| { type: "RESET"; generation: number }
	)
>;
export type AutonomousNetworkState = Readonly<{
	phase: "idle" | "reserved" | "pending" | "ended" | "halted" | "failed";
	code:
		| "IDLE"
		| "RESERVED"
		| "PENDING"
		| "RECORDED"
		| AutonomousNetworkHalt
		| AutonomousNetworkFailure;
	at: number;
	attempt: AutonomousAttempt | null;
	run: string;
	keyHash: string;
	routeHash: string;
	generation: number;
	dispatchedAt: number | null;
	sentAt: number | null;
	skewMs: number | null;
	earliestAt: number | null;
	latestAt: number | null;
	receivedAt: number | null;
	debitUntil: number | null;
}>;
