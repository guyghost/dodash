import {
	DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS,
	type PaperPositionProtectionOptions,
} from "./paper-position-protection.js";

type Options = Partial<PaperPositionProtectionOptions>;

/** Diagnostic historique uniquement : partir de C, jamais d’une variante déjà appliquée. */
export function resolvePaperAtrDistance(
	mode: string,
	options: Options | undefined,
): Options | "INVALID" {
	if ((mode !== "C" && mode !== "TIGHT" && mode !== "WIDE") || !options)
		return "INVALID";
	const effective = {
		...DEFAULT_PAPER_POSITION_PROTECTION_OPTIONS,
		...options,
	};
	if (
		effective.atrAdaptiveTrailing !== true ||
		effective.trailAtrMultTier1MultiMinute !== 1.25 ||
		effective.trailAtrMultTier2MultiMinute !== 1
	)
		return "INVALID";
	if (mode === "C") return options;
	return Object.freeze({
		...options,
		trailAtrMultTier1MultiMinute: mode === "TIGHT" ? 1 : 1.5,
		trailAtrMultTier2MultiMinute: mode === "TIGHT" ? 0.8 : 1.2,
	});
}
