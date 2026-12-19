export type PaperHoldoutStudy = "BREAKOUT" | "ABC";

export interface PaperHoldoutControl {
	state: "WAITING" | "COMPLETE" | "EXPIRED" | "FAILED" | "HALTED";
	sha256: string | null;
}

export type PaperHoldoutInspection =
	| { type: "ARCHIVE_VALID"; sha256: string }
	| { type: "ARCHIVE_ABSENT" | "ARCHIVE_INVALID" | "IO_FAILED" };

export type PaperHoldoutCapture =
	"CAPTURE_WRITTEN" | "CAPTURE_CONFLICT" | "SOURCE_UNAVAILABLE" | "IO_FAILED";

export interface PaperHoldoutScheduleInput {
	study: PaperHoldoutStudy;
	control: PaperHoldoutControl;
	event: "TICK" | "STOP" | "RESET";
}

export interface PaperHoldoutScheduleEffects {
	now: () => number;
	inspect: () => Promise<PaperHoldoutInspection>;
	capture: () => Promise<PaperHoldoutCapture>;
}

export interface PaperHoldoutScheduleResult {
	code: PaperHoldoutControl["state"] | "SOURCE_UNAVAILABLE";
	control: PaperHoldoutControl;
}
