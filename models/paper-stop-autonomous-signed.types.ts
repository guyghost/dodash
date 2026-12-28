import type {
	AutonomousSummary,
	PaperStopAutonomousState,
} from "./paper-stop-autonomous.types.js";
import type { AutonomousSharedAllocation } from "./paper-stop-autonomous-egress.js";
import type {
	PaperStopAutonomousReleaseState,
	ReleaseDossier,
} from "./paper-stop-autonomous-release.types.js";
export type AutonomousSignedDayHead = Readonly<{
	seq: number;
	root: string;
	owner: string;
	state: PaperStopAutonomousState;
}>;
export type AutonomousSignedDayFailure =
	| "INVALID_CONFIG"
	| "INVALID_TIME"
	| "INVALID_JOURNAL"
	| "MISMATCH"
	| "EXPIRED";
export type AutonomousSignedDayHalt =
	| "UNCERTAIN"
	| "WATCH_LOST"
	| "RATE_LIMIT"
	| "BUDGET"
	| "INCOMPLETE"
	| "CONFLICT";
export type AutonomousSignedDayEvent = Readonly<
	{ now: number } & (
		| {
				type: "INSPECTED";
				release: PaperStopAutonomousReleaseState;
				dossier: ReleaseDossier;
				allocation: AutonomousSharedAllocation;
		  }
		| {
				type: "CONFIRMED" | "RECOVERED" | "FINISHED";
				head: AutonomousSignedDayHead;
				confirmed: boolean;
		  }
		| {
				type: "CLOSED";
				head: AutonomousSignedDayHead;
				confirmed: boolean;
				alarm: number | null;
				closed: boolean;
		  }
		| { type: "STOP" }
		| { type: "HALT"; code: AutonomousSignedDayHalt }
		| { type: "FAIL"; code: AutonomousSignedDayFailure }
		| { type: "RESET"; generation: number }
	)
>;
export type AutonomousSignedDayState = Readonly<{
	phase:
		| "idle"
		| "pending"
		| "running"
		| "verifying"
		| "ended"
		| "halted"
		| "failed";
	code:
		| "IDLE"
		| "INSPECTED"
		| "CONFIRMED"
		| "RECOVERED"
		| "FINISHED"
		| "COMPLETE"
		| "STOP"
		| AutonomousSignedDayFailure
		| AutonomousSignedDayHalt;
	at: number;
	generation: number;
	economicGeneration: number;
	qualifiedAt?: number;
	owner: string;
	owners: readonly string[];
	consumed: readonly string[];
	run: string;
	hash: string;
	configHash: string;
	workerVersion: string;
	transportHash: string;
	budgetHash: string;
	seq: number;
	root: string;
	bookHash: string;
	publishedAt: number | null;
	leaseUntil: number;
	watchUntil: number;
	validUntil: number;
	summary: AutonomousSummary | null;
}>;
