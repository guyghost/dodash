export type EarlyReservation = Readonly<{
	archiveStart: number;
	lastDueAt: number;
}>;
export type EarlyPlan = Readonly<{
	run: string;
	startAt: number;
	archiveStart: number;
	endAt: number;
	firstDueAt: number;
	lastDueAt: number;
	leaseUntil: number;
	qualifiedAt: number;
}>;
export type AutonomousEarlyHalt =
	| "STOP"
	| "BUDGET"
	| "RATE_LIMIT"
	| "WATCH_LOST"
	| "UNCERTAIN"
	| "INCOMPLETE"
	| "CONFLICT";
export type AutonomousEarlyFailure =
	| "INVALID_CONFIG"
	| "INVALID_TIME"
	| "INVALID_PROOF"
	| "INVALID_JOURNAL"
	| "MISMATCH"
	| "EXPIRED";
type Artifact = { codeHash: string; configHash: string; image: string };
type Target = {
	workerVersion: string;
	image: string;
	qualificationHash: string;
	reservations: readonly EarlyReservation[];
};
type Head = {
	run: string;
	hash: string;
	owner: string;
	root: string;
	confirmed: true;
};
export type AutonomousEarlyEvent = Readonly<
	{ now: number; generation: number } & (
		| ({
				type: "STAGED";
				testsHash: string;
				rollbackHash: string;
				isolated: true;
		  } & Artifact)
		| ({
				type: "DEPLOYED";
				workerVersion: string;
				exclusive: true;
				independent: true;
		  } & Artifact)
		| ({
				type: "QUALIFIED";
				startedAt: number;
				verified: true;
				closed: true;
		  } & Target)
		| ({
				type: "INSPECTED";
				plan: EarlyPlan;
				hash: string;
				owner: string;
				challenge: string;
				watchUntil: number;
				protocol: "P2.1z10-v1";
				profile: "CLOUDFLARE_SHARED_V1";
				verified: true;
				exclusive: true;
				embargo: true;
				approved: true;
		  } & Target)
		| ({ type: "CONFIRMED"; armed: true; simulated: false; seq: 1 } & Head)
		| ({ type: "RECOVERED"; previousOwner: string } & Head)
		| ({ type: "FINISHED"; publications: 288; decisions: 1152 } & Head)
		| {
				type: "CLOSED";
				run: string;
				hash: string;
				finishRoot: string;
				matched: true;
				closed: true;
				owner: null;
				alarm: null;
				inFlight: 0;
				instances: 0;
		  }
		| { type: "STOP" | "RESET" }
		| { type: "HALT"; code: AutonomousEarlyHalt }
		| { type: "FAIL"; code: AutonomousEarlyFailure }
	)
>;
export type AutonomousEarlyState = Readonly<
	Artifact & {
		phase:
			| "idle"
			| "staged"
			| "locked"
			| "planned"
			| "pending"
			| "running"
			| "verifying"
			| "sealed"
			| "halted"
			| "failed";
		code:
			| "IDLE"
			| "STAGED"
			| "LOCKED"
			| "PLANNED"
			| "BLOCKED"
			| "PENDING"
			| "RUNNING"
			| "VERIFYING"
			| "SEALED"
			| AutonomousEarlyHalt
			| AutonomousEarlyFailure;
		at: number;
		generation: number;
		plan: EarlyPlan | null;
		workerVersion: string;
		qualificationHash: string;
		hash: string;
		owner: string | null;
		root: string;
		watchUntil: number;
		consumed: readonly string[];
	}
>;
