import type {
	PaperStopCloudEvent,
	PaperStopCloudState,
} from "./paper-stop-cloud.types.js";

// START et END sont locaux : seuls les événements du relais avancent seq.
export type PaperStopFeedEvent =
	| { type: "START" }
	| { type: "END" }
	| { type: "FAIL" }
	| { type: "RESET" }
	| (PaperStopCloudEvent & {
			type:
				| "PUBLISH"
				| "RESERVE"
				| "BOOK"
				| "MISS"
				| "UNAVAILABLE"
				| "STOP"
				| "RATE_LIMIT"
				| "RECOVER";
	  });

export type PaperStopFeedState = Readonly<{
	productId: string;
	status: "idle" | "ready" | "pending" | "ended" | "failed" | "halted";
	code: PaperStopCloudState["code"] | "STARTED" | "FAILED";
	seq: number;
	cloud: PaperStopCloudState;
}>;
