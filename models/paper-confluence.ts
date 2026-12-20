type Signal = { readonly strategyId: string; readonly side: string };
const strategies = ["ema-cross", "breakout", "rsi-reversion"];
const modes = ["C", "ADX_AFTER", "REQUIRE_SURVIVOR", "DUAL_ONLY"];

function indexSignals(signals: readonly Signal[]) {
	if (!Array.isArray(signals) || signals.length > strategies.length)
		return null;
	const sides = new Map<string, string>();
	for (const signal of signals) {
		if (
			!signal ||
			!strategies.includes(signal.strategyId) ||
			sides.has(signal.strategyId) ||
			!["BUY", "SELL", "HOLD"].includes(signal.side)
		)
			return null;
		sides.set(signal.strategyId, signal.side);
	}
	return sides;
}

/** Diagnostic à plat après la politique ordinaire. Une omission porte sur la décision entière. */
export function resolvePaperConfluence(
	mode: string,
	adx: number,
	raw: readonly Signal[],
	kept: readonly Signal[],
): "KEEP" | "OMIT" | "INVALID" {
	if (!modes.includes(mode) || !Number.isFinite(adx) || adx < 0 || adx > 100)
		return "INVALID";
	const before = indexSignals(raw),
		after = indexSignals(kept);
	if (!before || !after) return "INVALID";
	let active: string | undefined;
	for (const [id, side] of after) {
		if (before.get(id) !== side) return "INVALID";
		if (side === "HOLD") continue;
		if (mode !== "C" && active && side !== active) return "INVALID";
		active = side;
	}
	if (mode === "C" || !active) return "KEEP";
	const ema = after.get("ema-cross") === active;
	const breakout = after.get("breakout") === active;
	if (mode === "DUAL_ONLY") return ema && breakout ? "KEEP" : "OMIT";
	if (!ema || breakout) return "KEEP";
	// Même borne que filterPaperEntrySignals, ici sur les confirmations ayant survécu.
	if (mode === "ADX_AFTER") return adx < 22 ? "OMIT" : "KEEP";
	return before.get("breakout") === active ? "OMIT" : "KEEP";
}
