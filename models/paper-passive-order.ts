import {
	evaluatePaperPassiveLimitFill,
	type PaperPolicyCandle,
} from "./paper-signal-policy.js";

export interface PassiveOrder {
	readonly clientOrderId: string;
	readonly productId: string;
	readonly side: "BUY" | "SELL";
	readonly quantity: number;
	readonly limitPrice: number;
	readonly decisionClose: number;
	readonly intervalMs: number;
	readonly priorStop: {
		readonly side: "LONG" | "SHORT";
		readonly stopLossPrice: number;
	} | null;
}

export type PassiveObservation =
	| { readonly kind: "MISSING" }
	| { readonly kind: "AMBIGUOUS" }
	| {
			readonly kind: "UNIQUE";
			readonly candle: PaperPolicyCandle & {
				readonly productId: string;
				readonly intervalMs: number;
			};
	  };

type PassiveFailure = {
	readonly kind: "FAIL";
	readonly reason:
		| "INVALID_LIMIT_PRICE"
		| "MISSING_EXECUTION_CANDLE"
		| "INVALID_EXECUTION_CANDLE"
		| "INVALID_ORDER"
		| "INVALID_TIME"
		| "INVALID_FILL_PROOF"
		| "BROKER_REJECTED";
};

export type PassiveResolution =
	| { readonly kind: "WAIT" }
	| {
			readonly kind: "FILL";
			readonly price: number;
			readonly effectiveAt: number;
	  }
	| { readonly kind: "EXPIRE"; readonly reason: "LIMIT_NOT_CROSSED" }
	| { readonly kind: "CANCEL"; readonly reason: "PRIOR_STOP" }
	| PassiveFailure;

const positive = (value: number) => Number.isFinite(value) && value > 0;
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0;
const nonEmpty = (value: string) =>
	typeof value === "string" && value.trim().length > 0;

export const validatePassiveOrder = (
	order: PassiveOrder,
): PassiveFailure | null => {
	const { decisionClose, intervalMs, priorStop } = order;
	if (
		!timestamp(decisionClose) ||
		!Number.isSafeInteger(intervalMs) ||
		intervalMs <= 0 ||
		!timestamp(decisionClose + intervalMs)
	)
		return { kind: "FAIL", reason: "INVALID_TIME" };
	if (!positive(order.limitPrice))
		return { kind: "FAIL", reason: "INVALID_LIMIT_PRICE" };
	if (
		!nonEmpty(order.clientOrderId) ||
		!nonEmpty(order.productId) ||
		(order.side !== "BUY" && order.side !== "SELL") ||
		!positive(order.quantity) ||
		(priorStop !== null &&
			((priorStop?.side !== "LONG" && priorStop?.side !== "SHORT") ||
				!positive(priorStop.stopLossPrice)))
	)
		return { kind: "FAIL", reason: "INVALID_ORDER" };
	return null;
};

export const resolvePassiveOrder = (
	order: PassiveOrder,
	observation: PassiveObservation,
	observedAt: number,
): PassiveResolution => {
	const invalid = validatePassiveOrder(order);
	if (invalid) return invalid;
	if (!timestamp(observedAt)) return { kind: "FAIL", reason: "INVALID_TIME" };

	// PP3. Même la présence de la bougie ne doit pas influencer une décision anticipée.
	const effectiveAt = order.decisionClose + order.intervalMs;
	if (observedAt < effectiveAt) return { kind: "WAIT" };
	if (observation.kind === "MISSING") {
		return { kind: "FAIL", reason: "MISSING_EXECUTION_CANDLE" };
	}
	if (observation.kind !== "UNIQUE") {
		return { kind: "FAIL", reason: "INVALID_EXECUTION_CANDLE" };
	}
	const { candle } = observation;
	if (
		candle?.productId !== order.productId ||
		candle.intervalMs !== order.intervalMs ||
		candle.start !== order.decisionClose ||
		![candle.open, candle.high, candle.low, candle.close].every(positive) ||
		candle.low > Math.min(candle.open, candle.close) ||
		candle.high < Math.max(candle.open, candle.close)
	)
		return { kind: "FAIL", reason: "INVALID_EXECUTION_CANDLE" };

	// PP4. Le seul stop éligible est celui figé à la clôture de décision.
	const stop = order.priorStop;
	if (
		(stop?.side === "LONG" && candle.low <= stop.stopLossPrice) ||
		(stop?.side === "SHORT" && candle.high >= stop.stopLossPrice)
	)
		return { kind: "CANCEL", reason: "PRIOR_STOP" };

	const result = evaluatePaperPassiveLimitFill({
		orderType: "LIMIT",
		side: order.side,
		limitPrice: order.limitPrice,
		executionCandle: candle,
	});
	if (result.filled)
		return { kind: "FILL", price: order.limitPrice, effectiveAt };
	return result.reason === "LIMIT_NOT_CROSSED"
		? { kind: "EXPIRE", reason: result.reason }
		: { kind: "FAIL", reason: result.reason };
};
