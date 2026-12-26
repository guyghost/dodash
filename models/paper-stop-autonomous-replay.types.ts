export type ReplayBinding = Readonly<{
	manifest: string;
	generation: number;
	root: string;
}>;
export type ReplayTarget = Readonly<{
	seq: number;
	head: string;
	bookHash: string;
}>;
export type ReplayTip = ReplayTarget & Readonly<{ ackAt: number }>;
export type ReplayVeto =
	| "STOP"
	| "UNCERTAIN"
	| "INCOMPLETE"
	| "MISMATCH"
	| "INVALID_JOURNAL"
	| "EXPIRED";
export type PaperStopReplayCheckpoint = Readonly<{
	status: "idle" | "following" | "draining" | "checked" | "failed" | "halted";
	code: "IDLE" | "OPEN" | "CHECKPOINT" | "FROZEN" | "CHECKED" | ReplayVeto;
	binding: ReplayBinding | null;
	deadline: number;
	lastAt: number;
	checkpoint: ReplayTip | null;
	frozen: ReplayTarget | null;
}>;
export type PaperStopReplayEvent = Readonly<
	{ now: number } & (
		| { type: "OPEN"; binding: ReplayBinding; deadline: number }
		| {
				type: "CHECKPOINT" | "CAUGHT_UP";
				binding: ReplayBinding;
				tip: ReplayTip;
				from: number;
				parent: string;
				complete: boolean;
		  }
		| { type: "FREEZE"; binding: ReplayBinding; tip: ReplayTarget }
		| { type: "VETO"; code: ReplayVeto }
		| { type: "STOP" }
		| { type: "RESET" }
	)
>;
