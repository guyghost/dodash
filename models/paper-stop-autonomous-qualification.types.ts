export type AutonomousQualificationPhase =
	| "idle"
	| "reserved"
	| "starting"
	| "running"
	| "pending"
	| "checkpoint"
	| "sealed"
	| "stopping"
	| "ended"
	| "halted"
	| "failed";
export type AutonomousQualificationFailure =
	| "INVALID_CONFIG"
	| "INVALID_TIME"
	| "INVALID_PROOF"
	| "MISMATCH"
	| "SHUTDOWN_FAILED"
	| "EXPIRED";
export type AutonomousQualificationFrame = Readonly<{
	seq: number;
	kind: "CANDIDATE" | "PUBLISH" | "BOOK";
	generation: number;
	revision: number;
	parentHash: string;
	requestHash: string;
}>;
export type AutonomousQualificationBinding = Readonly<{
	owner: string;
	probeAt: number;
	version: string;
	root: string;
}>;
export type AutonomousQualificationEvent = Readonly<
	{ at: number } & (
		| {
				type: "TICK";
				probeAt: number;
				scheduledTime: number;
				version: string;
				image: string;
				owner: string;
		  }
		| { type: "START"; alarmAt: number; running: boolean }
		| { type: "READY"; attempts: number; status: number; bytes: number }
		| ({ type: "RESERVE" } & AutonomousQualificationFrame)
		| {
				type: "ACK";
				seq: number;
				requestHash: string;
				responseHash: string;
				bookHash: string;
				sale: boolean;
		  }
		| ({
				type: "RESUME";
				generation: number;
				bookHash: string;
		  } & AutonomousQualificationBinding)
		| { type: "STOP" }
		| ({ type: "STOP" } & AutonomousQualificationBinding)
		| {
				type: "CLOSED";
				running: boolean;
				inFlight: boolean;
				alarmAt: number | null;
		  }
		| { type: "WATCH_LOST" | "UNCERTAIN" | "ALARM" | "RESET" }
		| { type: "FAIL"; code: AutonomousQualificationFailure }
	)
>;
export type AutonomousQualificationState = Readonly<{
	phase: AutonomousQualificationPhase;
	code:
		| "IDLE"
		| "REFUSED"
		| "RESERVED"
		| "STARTING"
		| "READY"
		| "PENDING"
		| "ACK"
		| "CHECKPOINT"
		| "RESUMED"
		| "SEALED"
		| "STOPPING"
		| "RECORDED"
		| "STOP"
		| "WATCH_LOST"
		| "UNCERTAIN"
		| AutonomousQualificationFailure;
	at: number;
	probeAt: number;
	owner: string;
	run: string;
	version: string;
	image: string;
	startedAt: number;
	seq: number;
	generation: number;
	revision: number;
	bookHash: string;
	sales: number;
	pending: AutonomousQualificationFrame | null;
	candidateHash: string | null;
	checkpointRoot: string | null;
	stopRoot: string | null;
}>;
