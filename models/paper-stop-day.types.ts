type Stamp = Readonly<{ runId: string; now: number; revision: number }>;
export type PaperStopDayEvent =
	| { type: "ARM" }
	| { type: "RESET" }
	| (Stamp & { type: "SIMULATE" })
	| (Stamp & { type: "TICK" })
	| (Stamp & { type: "STOP" })
	| (Stamp & { type: "RATE_LIMIT" })
	| (Stamp & { type: "RECOVER" })
	| Readonly<{
			type: "COMMIT";
			revision: number;
			closeAt: number;
			publishedAt: number;
			decisions: number;
			reads: number;
			shared: number;
	  }>;
export type PaperStopDayTotals = Readonly<{
	candlePosts: number;
	candleRows: number;
	decisions: number;
	reads: number;
	shared: number;
}>;
export type PaperStopDayState = Readonly<{
	status: "idle" | "waiting" | "pending" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "WAIT"
		| "RESERVED"
		| "COMMITTED"
		| "ENDED"
		| "STOPPED"
		| "RATE_LIMIT"
		| "LOST"
		| "LAG_LIMIT"
		| "NOT_AUTHORIZED"
		| "EXPIRED"
		| "INVALID_CONFIG"
		| "INVALID_IDENTITY"
		| "INVALID_TIME"
		| "INVALID_REVISION"
		| "INVALID_SEQUENCE"
		| "INVALID_BUDGET"
		| "INVALID_BATCH"
		| "RESET"
		| "JOURNAL_USED";
	cursor: number;
	dueAt: number | null;
	lastAt: number | null;
	publishedAt: number | null;
	totals: PaperStopDayTotals;
}>;
