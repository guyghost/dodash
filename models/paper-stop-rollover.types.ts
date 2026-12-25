import type {
	StopSettlementId,
	StopSettlementState,
} from "./paper-stop-settlement.types.js";

type Grid = Readonly<{ revision: number; closeAt: number }>;
export type StopRolloverPocket = Readonly<
	Grid & {
		productId: string;
		equity: number;
		exposure: number;
		dailyPnl: number;
		openingEquity: number;
		utcDayStart: number;
	}
>;
export type StopRolloverStep = Readonly<
	Grid & { hash: string; pockets: readonly StopRolloverPocket[] }
>;
export type StopRolloverEvent = Readonly<
	| {
			type: "SOURCE_VERIFIED";
			id: StopSettlementId;
			source: StopSettlementState;
			hash: string;
	  }
	| (Grid & { type: "STEP_REQUESTED"; parent: string })
	| (StopRolloverStep & { type: "STEP_VERIFIED"; parent: string })
	| { type: "SAVED"; revision: number; hash: string }
	| { type: "RESTORE"; id: StopSettlementId; revision: number; hash: string }
	| { type: "FAIL" | "HALT" }
>;
export type StopRolloverState = Readonly<{
	status:
		| "idle"
		| "ready"
		| "advancing"
		| "saving"
		| "ended"
		| "failed"
		| "halted";
	code:
		| "IDLE"
		| "READY"
		| "ADVANCING"
		| "SAVING"
		| "ENDED"
		| "INSUFFICIENT_DEPTH"
		| "FAIL"
		| "HALTED"
		| "INVALID_SOURCE"
		| "INVALID_STEP"
		| "INVALID_WINDOW"
		| "INVALID_JOURNAL"
		| "INVALID_SEQUENCE";
	id: StopSettlementId | null;
	revision: number;
	closeAt: number | null;
	hash: string | null;
	pockets: readonly StopRolloverPocket[];
	pending: StopRolloverStep | null;
}>;
