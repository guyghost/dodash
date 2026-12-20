import { resolvePaperBreakEven } from "./paper-break-even.js";
import { normalizePaperPositionProtection } from "./paper-position-protection.js";

type Input = Parameters<typeof resolvePaperBreakEven>[0];
type Decision = ReturnType<typeof resolvePaperBreakEven>;
const invalid = Object.freeze({ kind: "INVALID_BREAK_EVEN" } as const);
const keep = Object.freeze({ kind: "KEEP" } as const);

/** Diagnostic sur la clôture réglée ; aucun changement de la protection de la bougie courante. */
export function resolvePaperAtrBreakEven(
	mode: string,
	input: Input,
	atr: number,
): Decision {
	if (input?.mode !== "NET_AT_CLOSE") return invalid;
	if (mode === "FIXED_45") return resolvePaperBreakEven(input);
	if (mode !== "ATR_1" || !Number.isFinite(atr) || atr <= 0) return invalid;
	const {
		close,
		closeAt,
		intervalMs,
		positionQuantity,
		averagePrice,
		pending,
		feeBps,
		slippageBps,
	} = input;
	if (
		intervalMs !== 300_000 ||
		!Number.isSafeInteger(closeAt) ||
		closeAt < 0 ||
		closeAt % intervalMs !== 0 ||
		!Number.isFinite(close) ||
		close <= 0 ||
		!Number.isFinite(positionQuantity) ||
		!Number.isFinite(averagePrice) ||
		typeof pending !== "boolean" ||
		!Number.isFinite(feeBps) ||
		feeBps < 0 ||
		feeBps >= 10_000 ||
		!Number.isFinite(slippageBps) ||
		slippageBps < 0 ||
		slippageBps >= 10_000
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
	if (pending || closeAt - intervalMs < p.enteredAt) return keep;
	const threshold = long ? averagePrice + atr : averagePrice - atr;
	const s = slippageBps / 10_000,
		f = feeBps / 10_000;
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
