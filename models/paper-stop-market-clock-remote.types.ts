import type { StopMarketClockCloudState } from "./paper-stop-market-clock-cloud.types.js";
export type StopMarketClockRemoteProfile =
	"clock-remote" | "clock-remote-checkpoint";
export type StopMarketClockRemoteFailure =
	| "INVALID_CONFIG"
	| "INVALID_PROOF"
	| "EXPIRED"
	| "MISMATCH"
	| "SHUTDOWN_FAILED";
export type StopMarketClockRemoteCloud = Pick<
	StopMarketClockCloudState,
	| "mode"
	| "session"
	| "bootId"
	| "status"
	| "code"
	| "seq"
	| "digest"
	| "ack"
	| "saleSeq"
>;
export type StopMarketClockRemoteEvent = Readonly<
	| {
			type: "TICK";
			probeAt: string | undefined;
			scheduledTime: number;
			now: number;
			object: string;
			mode: string;
			version: string;
			image: string;
	  }
	| {
			type: "READY";
			now: number;
			startedAt: number;
			bootId: string;
			node: string;
			platform: string;
			arch: string;
			image: string;
	  }
	| { type: "SEALED"; now: number; cloud: StopMarketClockRemoteCloud }
	| {
			type: "STOPPED";
			now: number;
			cloud: StopMarketClockRemoteCloud;
			destroyed: boolean;
			inFlight: boolean;
			alarm: boolean;
	  }
	| { type: "STOP" | "RECOVER" | "HALT" | "RESET" }
	| { type: "FAIL"; code: StopMarketClockRemoteFailure }
>;
export type StopMarketClockRemoteState = Readonly<{
	status:
		| "idle"
		| "reserved"
		| "running"
		| "closing"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "DISARMED"
		| "WRONG_TICK"
		| "OUTSIDE_WINDOW"
		| "RESERVED"
		| "READY"
		| "SEALED"
		| "RECORDED"
		| "STOP"
		| "INCOMPLETE"
		| "UNCERTAIN"
		| StopMarketClockRemoteFailure;
	object: string;
	mode: string;
	version: string;
	image: string;
	at: number;
	scheduledTime: number;
	lastAt: number;
	startedAt: number;
	bootId: string;
	digest: string;
}>;
export type StopMarketClockRemoteRead = Readonly<{
	state: StopMarketClockRemoteState;
	root: string;
	hash: string;
	bytes: number;
	pages: number;
}>;
export type StopMarketClockRemoteProof = Readonly<{
	first: StopMarketClockRemoteRead | null;
	second: StopMarketClockRemoteRead | null;
	replay: boolean | null;
	sale: boolean | null;
	chronology: boolean | null;
	dormant: boolean | null;
	checkpoint?: boolean | null;
	alarmCleared?: boolean | null;
}>;
