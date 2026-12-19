// Offline only. The average basis already includes the entry commission.
export function resolvePaperTimeExit(
	input: Readonly<{
		mode?: "OFF" | "LOSS_AT_15M";
		intervalMs: number;
		enteredAt: number | null;
		closeAt: number;
		positionQuantity: number;
		averagePrice: number;
		close: number;
		feeBps: number;
		slippageBps: number;
		pending: boolean;
		existingExit: boolean;
	}>,
): "KEEP" | "INVALID_TIME_EXIT" | "PAPER_TIME_EXIT" {
	if (input.mode === undefined || input.mode === "OFF") return "KEEP";
	const {
		intervalMs,
		enteredAt,
		closeAt,
		positionQuantity: q,
		averagePrice: a,
		close,
		pending,
		existingExit,
	} = input;
	const f = input.feeBps / 10000,
		s = input.slippageBps / 10000;
	if (
		input.mode !== "LOSS_AT_15M" ||
		intervalMs !== 300000 ||
		!Number.isSafeInteger(closeAt) ||
		closeAt < 0 ||
		closeAt % intervalMs !== 0 ||
		!Number.isFinite(q) ||
		!Number.isFinite(close) ||
		close <= 0 ||
		!Number.isFinite(a) ||
		!(f >= 0 && f < 1 && s >= 0 && s < 1) ||
		typeof pending !== "boolean" ||
		typeof existingExit !== "boolean"
	)
		return "INVALID_TIME_EXIT";
	if (q === 0)
		return a === 0 && enteredAt === null ? "KEEP" : "INVALID_TIME_EXIT";
	if (
		a <= 0 ||
		enteredAt === null ||
		!Number.isSafeInteger(enteredAt) ||
		enteredAt < 0 ||
		enteredAt > closeAt
	)
		return "INVALID_TIME_EXIT";
	if (pending || existingExit || closeAt - enteredAt !== 900000) return "KEEP";
	const net = q > 0 ? close * (1 - s) * (1 - f) : close * (1 + s) * (1 + f);
	if (!Number.isFinite(net) || net <= 0) return "INVALID_TIME_EXIT";
	return (q > 0 ? net < a : net > a) ? "PAPER_TIME_EXIT" : "KEEP";
}
