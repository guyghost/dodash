// Offline A0 comparison only. Never infer direction from a strategy ID.
export type PaperShortEntryMode =
	"OFF" | "LONG_ONLY" | "NO_SOLO_BREAKOUT_SHORT";
export function resolvePaperShortEntry(
	mode: PaperShortEntryMode,
	positionQuantity: number,
	order: { side: "BUY" | "SELL"; strategyIds: readonly string[] },
): "KEEP" | "OMIT_SHORT" {
	if (positionQuantity !== 0 || order.side !== "SELL") return "KEEP";
	if (
		mode === "LONG_ONLY" ||
		(mode === "NO_SOLO_BREAKOUT_SHORT" &&
			order.strategyIds.length === 1 &&
			order.strategyIds[0] === "breakout")
	)
		return "OMIT_SHORT";
	return "KEEP";
}
