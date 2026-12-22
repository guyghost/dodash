export type AutonomyAttempt = Readonly<{
	kind: "CANDLE" | "L2";
	productId: string;
	slotAt: number;
	sendAt: number;
	shared: boolean;
	revision: number;
}>;
export type PaperStopAutonomyEvent = Readonly<
	{ now: number } & (
		| { type: "ARM" | "SIMULATE" | "STOP" | "RECOVER" | "RESET" | "FINISH" }
		| { type: "RESERVE"; index: number }
		| { type: "SKIP"; index: number }
		| { type: "RATE_LIMIT"; index: number }
		| { type: "RESULT"; index: number; outcome: "OK" | "UNAVAILABLE" }
	)
>;
export type PaperStopAutonomyState = Readonly<{
	status: "idle" | "running" | "failed" | "halted" | "ended";
	code:
		| "IDLE"
		| "RUNNING"
		| "NOT_AUTHORIZED"
		| "RESERVED"
		| "SKIPPED"
		| "OK"
		| "MISSING"
		| "CANDLE_UNAVAILABLE"
		| "BUDGET"
		| "STOPPED"
		| "RATE_LIMIT"
		| "LOST"
		| "RECOVERED"
		| "ENDED"
		| "RESET"
		| "JOURNAL_USED"
		| "INVALID_TIME"
		| "INVALID_PLAN"
		| "INVALID_SEQUENCE"
		| "INVALID_RESULT"
		| "INVALID_COUNTERS"
		| "COLLISION";
	cursor: number;
	lastAt: number | null;
	inFlight: readonly number[];
	totals: Readonly<{
		candles: number;
		reads: number;
		shared: number;
		skipped: number;
		ok: number;
		missing: number;
	}>;
	recent: Readonly<{ candles: readonly number[]; reads: readonly number[] }>;
}>;
