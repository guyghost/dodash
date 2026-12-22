export type PaperStopCampaignCounters = Readonly<{
	eligible: number;
	attempts: number;
	valid: number;
}>;
export type PaperStopCampaignCoverage = Readonly<{
	fast: PaperStopCampaignCounters;
	slow: PaperStopCampaignCounters;
}>;
export type PaperStopCampaignTotals = PaperStopCampaignCoverage &
	Readonly<{ candlePosts: number; candleRows: number; decisions: number }>;
type Stamp = { runId: string; now: number; revision: number };
export type PaperStopCampaignEvent =
	| { type: "ARM" }
	| { type: "RESET" }
	| (Stamp & { type: "SIMULATE" })
	| (Stamp & { type: "TICK" })
	| (Stamp & { type: "COMMIT"; coverage: PaperStopCampaignCoverage })
	| (Stamp & { type: "STOP" })
	| (Stamp & { type: "RATE_LIMIT" })
	| (Stamp & { type: "LOST" });
export type PaperStopCampaignCode =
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
	| "INVALID_REVISION"
	| "INVALID_TIME"
	| "INVALID_SEQUENCE"
	| "INVALID_COVERAGE"
	| "INVALID_BUDGET"
	| "RESET"
	| "JOURNAL_USED";
export type PaperStopCampaignState = Readonly<{
	status: "idle" | "waiting" | "pending" | "halted" | "failed" | "ended";
	code: PaperStopCampaignCode;
	cursor: number;
	dueAt: number | null;
	lastAt: number | null;
	totals: PaperStopCampaignTotals;
}>;
