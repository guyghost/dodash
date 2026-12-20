const hourMs = 3_600_000;
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0;

/** Diagnostic à plat : KEEP conserve uniquement les entrées déjà admises par la politique. */
export function resolvePaperReentry(
	mode: string,
	triggeredAt: number,
	lastTradeAt: number | null,
	lastFixedStopAt: number | null,
): "KEEP" | "WAIT" | "INVALID" {
	if (
		(mode !== "C" && mode !== "ALL_60" && mode !== "STOP_60") ||
		!timestamp(triggeredAt)
	)
		return "INVALID";
	if (lastTradeAt === null)
		return lastFixedStopAt === null ? "KEEP" : "INVALID";
	if (
		!timestamp(lastTradeAt) ||
		lastTradeAt > triggeredAt ||
		(lastFixedStopAt !== null &&
			(!timestamp(lastFixedStopAt) || lastFixedStopAt > lastTradeAt))
	)
		return "INVALID";
	if (mode === "C" || (mode === "STOP_60" && lastFixedStopAt !== lastTradeAt))
		return "KEEP";
	return triggeredAt - lastTradeAt < hourMs ? "WAIT" : "KEEP";
}
