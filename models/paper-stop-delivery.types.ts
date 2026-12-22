export type PaperStopDeliveryProjection = Readonly<{
	productId: string;
	digest: string;
	seq: number;
}>;
export type PaperStopDeliveryEvent =
	| Readonly<{ type: "START"; firstClose: number }>
	| Readonly<{
			type: "COMMIT";
			revision: number;
			closeAt: number;
			previous: string | null;
			head: string;
			projections: readonly PaperStopDeliveryProjection[];
	  }>
	| Readonly<{ type: "ACK"; revision: number } & PaperStopDeliveryProjection>
	| Readonly<{ type: "STOP" | "FAIL" | "RESET" }>;

export type PaperStopDeliveryState = Readonly<{
	status: "idle" | "ready" | "pending" | "ended" | "failed" | "halted";
	code:
		| "IDLE"
		| "STARTED"
		| "COMMITTED"
		| "PENDING"
		| "ACKNOWLEDGED"
		| "DELIVERED"
		| "ENDED"
		| "STOPPED"
		| "FAILED"
		| "RESET"
		| "SESSION_USED"
		| "INVALID_SEQUENCE"
		| "INVALID_GRID"
		| "INVALID_CHAIN"
		| "INVALID_PROJECTIONS"
		| "INVALID_ACK";
	revision: number;
	head: string | null;
	confirmed: number;
	// Quatre lots au maximum, pour vérifier aussi les accusés tardifs.
	batches: readonly (readonly PaperStopDeliveryProjection[])[];
}>;
