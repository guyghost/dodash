import type {
	PaperPolicyIndicators,
	PaperPolicySignal,
} from "./paper-signal-policy.js";

export function paperDirectionalRegimes(ind: PaperPolicyIndicators) {
	const isBearishRegime =
		ind.minusDi !== undefined &&
		ind.plusDi !== undefined &&
		ind.minusDi > ind.plusDi * 1.2 &&
		ind.trendStrength >= 15 &&
		ind.emaFast < ind.emaSlow;
	const isBullishRegime =
		ind.plusDi !== undefined &&
		ind.minusDi !== undefined &&
		ind.plusDi > ind.minusDi * 1.25 &&
		ind.trendStrength >= 20 &&
		ind.emaFast >= ind.emaSlow;

	return { isBearishRegime, isBullishRegime };
}

/** Offline adapter only. The shell records rejected entries, never raw signals. */
export interface BreakoutDiagnostic {
	readonly mode: "DIRECTIONAL";
	readonly record: (
		productId: string,
		closeAt: number,
		side: "BUY" | "SELL",
	) => void;
}
export function resolvePaperBreakoutRegime(
	input: Pick<PaperPolicySignal, "side" | "strategyId"> & {
		readonly mode?: "OFF" | "DIRECTIONAL";
		readonly positionSide: "FLAT" | "LONG" | "SHORT";
		readonly timeframeMs: number;
		readonly indicators: PaperPolicyIndicators | null;
	},
): "KEEP" | "SKIP_BREAKOUT" {
	if (
		input.mode !== "DIRECTIONAL" ||
		input.timeframeMs !== 300000 ||
		input.positionSide !== "FLAT" ||
		input.strategyId !== "breakout" ||
		input.side === "HOLD"
	)
		return "KEEP";
	const ind = input.indicators;
	if (
		!ind ||
		![
			ind.plusDi,
			ind.minusDi,
			ind.emaFast,
			ind.emaSlow,
			ind.trendStrength,
		].every(Number.isFinite)
	)
		return "SKIP_BREAKOUT";
	const regimes = paperDirectionalRegimes(ind);
	const confirmed =
		input.side === "BUY" ? regimes.isBullishRegime : regimes.isBearishRegime;
	return confirmed ? "KEEP" : "SKIP_BREAKOUT";
}
