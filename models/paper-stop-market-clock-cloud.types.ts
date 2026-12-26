import type { StopMarketClockEvent } from "./paper-stop-market-clock.types.js";
import type {
	StopMarketRelayEvent,
	StopMarketRelayState,
} from "./paper-stop-market-relay.types.js";
export type StopMarketClockCloudMode = "WALL" | "INJECTED";
export type StopMarketClockCloudAck = Readonly<{
	session: string;
	bootId: string;
	seq: number;
	digest: string;
}>;
export type StopMarketClockCloudFrame = StopMarketClockCloudAck &
	Readonly<
		{ previous: string } & (
			| {
					kind: "PREFIX";
					data: {
						source: unknown;
						checkpoint: unknown;
						step: unknown;
						manifest: unknown;
					};
			  }
			| {
					kind: "RELAY";
					data: { event: StopMarketRelayEvent; payload: unknown };
			  }
			| { kind: "SEAL"; data: { trace: unknown; acks: readonly number[] } }
		)
	>;
export type StopMarketClockCloudFailure =
	| "INVALID_SEQUENCE"
	| "INVALID_FRAME"
	| "INVALID_JOURNAL"
	| "INVALID_TIME"
	| "EXPIRED"
	| "MISMATCH"
	| "SHUTDOWN_FAILED";
export type StopMarketClockCloudEvent = Readonly<
	| { type: "RESERVE"; mode: StopMarketClockCloudMode; session: string }
	| {
			type: "READY";
			bootId: string;
			node: string;
			platform: string;
			arch: string;
			protocol: string;
	  }
	| {
			type: "FRAME";
			frame: StopMarketClockCloudFrame;
			digest: string;
			verified: boolean;
	  }
	| ({ type: "SYNCED" } & StopMarketClockCloudAck)
	| {
			type: "SEAL";
			frame: StopMarketClockCloudFrame;
			digest: string;
			events: readonly StopMarketClockEvent[];
			verified: boolean;
	  }
	| { type: "STOPPED"; destroyed: boolean; verified: boolean }
	| { type: "FAIL"; code: StopMarketClockCloudFailure }
	| { type: "STOP" | "HALT" | "RECOVER" | "RESET" }
>;
export type StopMarketClockCloudState = Readonly<{
	status:
		| "idle"
		| "reserved"
		| "running"
		| "pending"
		| "sealed"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "RESERVED"
		| "READY"
		| "PENDING"
		| "SYNCED"
		| "SEALED"
		| "MATCH"
		| "STOP"
		| "INCOMPLETE"
		| "UNCERTAIN"
		| StopMarketClockCloudFailure;
	mode: StopMarketClockCloudMode | null;
	session: string;
	bootId: string;
	seq: number;
	digest: string;
	ack: StopMarketClockCloudAck | null;
	relay: StopMarketRelayState;
	saleSeq: number | null;
	prefix: Extract<StopMarketRelayEvent, { type: "START" }> | null;
}>;
