import {
	type PassiveOrder,
	type PassiveResolution,
	validatePassiveOrder,
} from "./paper-passive-order.js";

export type ReplayPriorStopMode = "EVALUATE_ALWAYS" | "STOP_FIRST";

/** Décision locale issue du règlement, jamais de la trace du moteur opposé. */
export function resolvePaperReplayPriorStop({
	mode,
	resolution,
	parent,
	positionQuantity: q,
}: {
	mode: ReplayPriorStopMode;
	resolution: PassiveResolution | null;
	parent: PassiveOrder | null;
	positionQuantity: number;
}) {
	if (mode === "EVALUATE_ALWAYS" || resolution?.kind !== "CANCEL")
		return { kind: "EVALUATE" } as const;
	if (
		!parent ||
		validatePassiveOrder(parent) !== null ||
		!Number.isFinite(q) ||
		q === 0 ||
		parent.priorStop?.side !== (q > 0 ? "LONG" : "SHORT")
	)
		return { kind: "INVALID_PRIOR_STOP" } as const;
	return {
		kind: "REDUCE",
		intent: {
			decisionId: `prior-stop:${parent.clientOrderId}`,
			type: "MARKET",
			limitPrice: null,
			side: q > 0 ? "SELL" : "BUY",
			quantity: Math.abs(q),
		},
	} as const;
}
