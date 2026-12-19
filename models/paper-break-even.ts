import {
	normalizePaperPositionProtection,
	type PaperPositionProtection,
} from "./paper-position-protection.js";

export type PaperBreakEvenDiagnostic = Readonly<{
	mode: "NET_AT_CLOSE";
	record: (
		productId: string,
		closeAt: number,
		close: number,
		prior: PaperPositionProtection,
		stopLossPrice: number,
	) => void;
}>;
type Input = Readonly<{
	mode?: "OFF" | "NET_AT_CLOSE";
	protection: PaperPositionProtection | null;
	close: number;
	closeAt: number;
	intervalMs: number;
	feeBps: number;
	slippageBps: number;
	pending: boolean;
	positionQuantity: number;
	averagePrice: number;
	lastTradeAt: number | null;
}>;
type Decision =
	| { readonly kind: "KEEP" | "INVALID_BREAK_EVEN" }
	| { readonly kind: "TIGHTEN"; readonly protection: PaperPositionProtection };
const keep = { kind: "KEEP" } as const;
const invalid = { kind: "INVALID_BREAK_EVEN" } as const;
/** Apply only to the next candle's carried protection, after all current settlements. */
export function resolvePaperBreakEven(input: Input): Decision {
	if (input.mode === undefined || input.mode === "OFF") return keep;
	const { close, closeAt, intervalMs, positionQuantity, averagePrice } = input;
	const s = input.slippageBps / 10000,
		f = input.feeBps / 10000;
	if (
		input.mode !== "NET_AT_CLOSE" ||
		intervalMs !== 300000 ||
		!Number.isSafeInteger(closeAt) ||
		closeAt < 0 ||
		closeAt % intervalMs !== 0 ||
		!Number.isFinite(close) ||
		close <= 0 ||
		!Number.isFinite(positionQuantity) ||
		!Number.isFinite(averagePrice) ||
		typeof input.pending !== "boolean" ||
		!(s >= 0 && s < 1 && f >= 0 && f < 1)
	)
		return invalid;
	if (positionQuantity === 0)
		return input.protection === null && averagePrice === 0 ? keep : invalid;
	const p = normalizePaperPositionProtection(input.protection);
	const long = positionQuantity > 0;
	if (
		!p ||
		p.side !== (long ? "LONG" : "SHORT") ||
		p.averagePrice !== averagePrice ||
		p.enteredAt === null ||
		p.enteredAt !== input.lastTradeAt ||
		p.enteredAt > closeAt
	)
		return invalid;
	if (input.pending || closeAt - intervalMs < p.enteredAt) return keep;
	const threshold = averagePrice * (long ? 1.0045 : 0.9955);
	const stopLossPrice =
		averagePrice / (long ? (1 - s) * (1 - f) : (1 + s) * (1 + f));
	if (
		!Number.isFinite(threshold) ||
		!Number.isFinite(stopLossPrice) ||
		stopLossPrice <= 0
	)
		return invalid;
	const tighten = long
		? close >= threshold &&
			close > stopLossPrice &&
			stopLossPrice > p.stopLossPrice
		: close <= threshold &&
			close < stopLossPrice &&
			stopLossPrice < p.stopLossPrice;
	return tighten
		? { kind: "TIGHTEN", protection: Object.freeze({ ...p, stopLossPrice }) }
		: keep;
}
