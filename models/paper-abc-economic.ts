import { ABC_PROTOCOL } from "./paper-abc-holdout.js";

// Resolve only registered pairs, never caller-supplied trading overrides.
export function resolvePaperAbcEconomic(arm: unknown, configHash: unknown) {
	if (arm !== "A" && arm !== "B" && arm !== "C") return "INVALID" as const;
	const registered = ABC_PROTOCOL.arms[arm];
	const shortEntry = arm === "A" ? "OFF" : "NO_SOLO_BREAKOUT_SHORT";
	const atrAdaptiveTrailing = arm === "C";
	if (
		configHash !== registered.configHash ||
		registered.shortEntry !== shortEntry ||
		registered.atrAdaptiveTrailing !== atrAdaptiveTrailing
	)
		return "INVALID" as const;
	return { shortEntry, atrAdaptiveTrailing } as const;
}
