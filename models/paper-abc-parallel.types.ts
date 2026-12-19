export type PaperAbcArm = "A" | "B" | "C";
export type PaperAbcProduct = "BTC-USD" | "ETH-USD" | "SOL-USD" | "XRP-USD";
export type PaperAbcState = {
	balances: Record<PaperAbcProduct, number>;
	limit: number;
};
export type PaperAbcPreflight = {
	runId: string;
	mode: string;
	transport: string;
	broker: string;
	version: string;
	firstClose: number;
	warmup: Record<PaperAbcProduct, number>;
	arms: readonly {
		arm: PaperAbcArm;
		identity: string;
		config: string;
		flat: boolean;
		state: PaperAbcState;
	}[];
};
export type PaperAbcCursor = {
	runId: string;
	close: number;
	fingerprint: string;
	revisions: Record<PaperAbcArm, number>;
};
export type PaperAbcSnapshot = {
	close: number;
	asOf: number;
	fingerprint: string;
	candles: readonly {
		productId: PaperAbcProduct;
		close: number;
		price: number;
	}[];
};
export type PaperAbcReceipt = {
	runId: string;
	arm: PaperAbcArm;
	identity: string;
	config: string;
	close: number;
	fingerprint: string;
	previousRevision: number;
	revision: number;
	decisions: readonly {
		productId: PaperAbcProduct;
		decision: "HOLD" | "RISK_REFUSED";
	}[];
	operations: readonly { productId: PaperAbcProduct; operationId: string }[];
	state: PaperAbcState;
};
export type PaperAbcBatch = {
	runId: string;
	mode: string;
	expectedClose: number;
	snapshot: PaperAbcSnapshot;
	receipts: readonly PaperAbcReceipt[];
	previous: PaperAbcCursor;
};
export type PaperAbcContext = {
	cursor: PaperAbcCursor | null;
	batch: PaperAbcBatch | null;
	stopRequested: boolean;
	endRequested: boolean;
};
export type PaperAbcEvent =
	| { type: "BEGIN_LOCAL_SIMULATION" }
	| {
			type: "PREFLIGHT_OK";
			preflight: PaperAbcPreflight;
			cursor?: PaperAbcCursor;
	  }
	| { type: "PREFLIGHT_FAILED" }
	| { type: "BATCH_RECEIVED"; snapshot: PaperAbcSnapshot }
	| { type: "ARM_STAGED"; receipt: PaperAbcReceipt }
	| { type: "ARM_FAILED" }
	| { type: "BATCH_TIMEOUT" }
	| { type: "BATCH_READY" }
	| { type: "COMMIT_OK" }
	| { type: "COMMIT_UNKNOWN" }
	| {
			type: "RECOVER";
			proof: "PRESENT" | "ABSENT" | "CONFLICT";
			cursor: PaperAbcCursor;
	  }
	| { type: "STOP" }
	| { type: "WINDOW_ENDED" }
	| { type: "RESET" };
