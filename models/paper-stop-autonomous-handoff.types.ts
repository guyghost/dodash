import type { autonomousGates } from "./paper-stop-autonomous-admission.js";
import type { EarlyReservation } from "./paper-stop-autonomous-early.types.js";

export type EarlyHandoffRole =
	| "AUDITOR"
	| "COMMAND"
	| "REMOTE"
	| "CALENDAR"
	| "PILOT"
	| (typeof autonomousGates)[number]
	| "OBSERVER";
export type EarlyHandoffFailure =
	| "INVALID_TIME"
	| "EXPIRED"
	| "INVALID_PROOF"
	| "CONFLICT"
	| "INCOMPLETE"
	| "UNCERTAIN";
export type EarlyHandoffState = Readonly<{
	phase:
		| "idle"
		| "audited"
		| "collecting"
		| "assembled"
		| "checking"
		| "complete"
		| "failed"
		| "halted";
	reason: EarlyHandoffFailure | "STOP" | null;
	missing: readonly EarlyHandoffRole[];
	marginMs: number | null;
	at: number;
	startAt: number | null;
	issuedAt: number | null;
	watchUntil: number | null;
	qualificationHash: string | null;
	sessionHash: string | null;
}>;

type Contribution =
	| { role: "OBSERVER"; observedAt: number }
	| { role: Exclude<EarlyHandoffRole, "AUDITOR" | "OBSERVER"> };
export type EarlyHandoffEvent =
	| { type: "RESET" }
	| ({ now: number } & (
			| {
					type: "AUDIT_CHECKED";
					qualifiedAt: number;
					reservations: readonly EarlyReservation[];
					qualificationHash: string;
			  }
			| {
					type: "CHALLENGE_BOUND";
					qualificationHash: string;
					sessionHash: string;
					watchUntil: number;
			  }
			| ({ type: "ROLE_CHECKED"; sessionHash: string } & Contribution)
			| { type: "DELIVERY_STARTED" | "DELIVERY_CHECKED"; sessionHash: string }
			| { type: "VETO" }
			| { type: "REJECTED"; reason: EarlyHandoffFailure }
	  ));
