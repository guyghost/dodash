import type {
	StopMarketRelayEvent,
	StopMarketRelayState,
} from "./paper-stop-market-relay.types.js";

type Timestamp = { now: number; civil: number };
type Timing = Readonly<{
	launchedAt: number;
	workerAt: number;
	startedAt: number;
	finishedAt: number;
	deliveredAt: number;
}>;
type Failure =
	| "INVALID_TIME"
	| "INVALID_SEQUENCE"
	| "INVALID_TRACE"
	| "INVALID_JOURNAL"
	| "INVALID_STEP"
	| "EXPIRED"
	| "MISMATCH";
export type StopMarketClockEvent = Readonly<
	Timestamp &
		(
			| { type: "ARM"; event: Extract<StopMarketRelayEvent, { type: "START" }> }
			| { type: "WAKE" | "STOP" | "RESET" }
			| { type: "FAIL"; code: Failure | "UNCERTAIN" | "INCOMPLETE" }
			| {
					type: "COMMIT";
					event: Exclude<StopMarketRelayEvent, { type: "START" }>;
			  }
			| { type: "LAUNCH"; launchedAt: number }
			| ({ type: "DELIVER" } & Timing)
		)
>;
export type StopMarketClockState = Readonly<{
	status: "idle" | "running" | "verifying" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "ARMED"
		| "AWAKE"
		| "COMMITTED"
		| "LAUNCHED"
		| "DELIVERED"
		| "PASS"
		| "STOP"
		| "UNCERTAIN"
		| "INCOMPLETE"
		| Failure;
	action:
		| "WAIT"
		| "BEGIN"
		| "RESERVE"
		| "RESULT"
		| "PUBLISH"
		| "VERIFY"
		| "NONE";
	dueAt: number | null;
	lastAt: number;
	lastCivil: number;
	relay: StopMarketRelayState;
	launchedAt: number | null;
	delivery: Timing | null;
	observations: number;
	publications: number;
	saleAt: number | null;
}>;
