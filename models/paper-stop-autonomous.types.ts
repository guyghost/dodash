import type {
	AutonomousEvidence,
	AutonomousManifest,
} from "./paper-stop-autonomous-admission.js";
export type AutonomousMode = "DAY" | "CONTINUOUS" | "EARLY";
export type AutonomousRenewal = Readonly<{
	origin: "PRIVATE_VERIFIED";
	run: string;
	owner: string;
	manifestHash: string;
	bookHash: string;
	segment: number;
	leaseUntil: number;
	verifiedAt: number;
	replayHash: string;
	budgetHash: string;
	rotationHash: string;
	reservations: AutonomousEvidence["reservations"];
}>;
export type AutonomousPosition = Readonly<{
	side: "LONG";
	enteredAt: number;
	stop: number;
	quantity: number;
}>;
export type AutonomousPositions = Readonly<
	Record<string, AutonomousPosition | null>
>;
export type AutonomousProtection = AutonomousPosition &
	Readonly<{ publishedAt: number; nextAt: number; lastBookAt: number | null }>;
export type AutonomousAttempt = Readonly<{
	family: "CANDLE" | "L2";
	productId: string;
	slotAt: number;
	generation: number;
	revision: number;
	parentHash: string;
	reservedAt: number;
}>;
export type AutonomousToken = Readonly<{
	run: string;
	owner: string;
	revision: number;
	closeAt: number;
	generation: number;
	parentHash: string;
	gridHash: string;
}>;
export type AutonomousHalt =
	| "STOP"
	| "RATE_LIMIT"
	| "BUDGET"
	| "INCOMPLETE"
	| "INSUFFICIENT_DEPTH"
	| "UNSUPPORTED_BOOK"
	| "CONFLICT"
	| "WATCH_LOST"
	| "UNCERTAIN";
export type AutonomousFailure =
	| "INVALID_CONFIG"
	| "INVALID_TIME"
	| "INVALID_SOURCE"
	| "INVALID_JOURNAL"
	| "INVALID_STEP"
	| "INVALID_SETTLEMENT"
	| "EXPIRED"
	| "MISMATCH";
export type PaperStopAutonomousEvent = Readonly<
	{ now: number } & (
		| {
				type: "SIMULATE";
				run: string;
				mode: AutonomousMode;
				owner: string;
				hash: string;
				watchUntil: number;
				leaseUntil: number;
				startAt?: number;
		  }
		| {
				type: "ARM";
				manifest: AutonomousManifest;
				evidence: AutonomousEvidence;
				authenticated: boolean;
		  }
		| { type: "WATCH"; watchUntil: number }
		| { type: "RECOVER"; owner: string; verified: boolean }
		| { type: "STOP" | "RATE_LIMIT" | "RESET" }
		| { type: "HALT"; code: AutonomousHalt }
		| { type: "FAIL"; code: AutonomousFailure }
		| ({ owner: string } & (
				| { type: "RESERVE"; revision: number }
				| {
						type: "RESULT";
						revision: number;
						productId: string;
						sentAt: number;
						receivedAt: number;
						ok: boolean;
				  }
				| { type: "GRID_VERIFIED"; revision: number; hash: string }
				| {
						type: "CANDIDATE";
						token: AutonomousToken;
						hash: string;
						deliveredAt: number;
				  }
				| {
						type: "PUBLISH";
						token: AutonomousToken;
						hash: string;
						positions: AutonomousPositions;
						decidedAt: number;
						merged: boolean;
				  }
				| { type: "RESERVE_L2"; slotAt: number }
				| ({
						type: "BOOK";
						sentAt: number;
						receivedAt: number;
						bookAt: number;
						bid: number;
						fillHash: string | null;
						bookHash?: string;
				  } & AutonomousAttempt)
				| ({ type: "MISS" } & AutonomousAttempt)
				| {
						type: "RENEW";
						leaseUntil: number;
						reconciled: boolean;
						budget: boolean;
						hash: string;
						proof?: AutonomousRenewal;
				  }
				| { type: "FINISH" }
				| { type: "RECONCILED"; verified: boolean; hash: string }
		  ))
	)
>;
export type AutonomousSummary = Readonly<{
	candles: number;
	rows: number;
	books: number;
	shared: number;
	sales: number;
	decisions: number;
	publications: number;
	rejected: number;
}>;
export type PaperStopAutonomousState = Readonly<{
	status:
		| "idle"
		| "waiting"
		| "collecting"
		| "computing"
		| "ready"
		| "watching"
		| "verifying"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "SIMULATED"
		| "ARMED"
		| "RESERVED"
		| "RESULT"
		| "COMPUTING"
		| "READY"
		| "PUBLISHED"
		| "RESERVED_L2"
		| "BOOK"
		| "SOLD"
		| "WATCH"
		| "RECOVERED"
		| "RENEWED"
		| "VERIFYING"
		| "COMPLETE"
		| AutonomousHalt
		| AutonomousFailure;
	run: string;
	mode: AutonomousMode | null;
	qualifiedAt?: number;
	simulated: boolean;
	owner: string | null;
	hash: string;
	bookHash: string;
	generation: number;
	revision: number;
	publishedAt: number | null;
	startAt: number;
	endAt: number;
	closeAt: number;
	dueAt: number | null;
	nextAt: number | null;
	leaseUntil: number;
	watchUntil: number;
	lastAt: number;
	token: AutonomousToken | null;
	candidateHash: string | null;
	computingAt: number | null;
	deliveredAt: number | null;
	positions: Readonly<Record<string, AutonomousProtection | null>>;
	inFlight: readonly AutonomousAttempt[];
	summary: AutonomousSummary;
	late: Readonly<{
		parentHash: string;
		generation: number;
		products: readonly string[];
	}> | null;
	segment: number;
	dailyBooks: number;
	bookDay: number;
}>;
