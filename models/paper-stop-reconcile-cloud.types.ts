import type { resolveInterlockTrial } from "./paper-stop-interlock-cloud.js";
export type ReconciliationTrialEvent = Readonly<
	{ now: number } & (
		| { type: "RESERVE_12"; at: number }
		| { type: "STOPPED_12" | "SETTLED" | "SAVE_14"; bootId: string }
		| {
				type: "RESERVE_13" | "RESERVE_14";
				alarmInfo: Readonly<{
					scheduledTime: number;
					isRetry: boolean;
					retryCount: number;
				}>;
		  }
		| {
				type: "AUTHORIZE_SETTLEMENT";
				bootId: string;
				verdict: ReturnType<typeof resolveInterlockTrial>;
		  }
		| { type: "STOPPED_13" | "STOPPED_14" | "FAIL" | "HALT" }
	)
>;
export type ReconciliationTrialState = Readonly<{
	status:
		| "idle"
		| "running12"
		| "waiting13"
		| "running13"
		| "settling"
		| "saved13"
		| "waiting14"
		| "running14"
		| "saved14"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "RESERVED_12"
		| "WAITING_13"
		| "RESERVED_13"
		| "AUTHORIZED"
		| "SAVED_13"
		| "WAITING_14"
		| "RESERVED_14"
		| "SAVED_14"
		| "MATCH"
		| "HALTED"
		| "FAIL"
		| "INVALID_TIME"
		| "INVALID_BOOT"
		| "INVALID_SEQUENCE"
		| "EXPIRED"
		| "NO_OVERLAP"
		| "INVALID_TRACE";
	at: number | null;
	startedAt: number | null;
	lastAt: number | null;
	boot12: string | null;
	boot13: string | null;
	boot14: string | null;
}>;
