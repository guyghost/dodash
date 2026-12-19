import {
	type DailyRiskAssessment,
	type DailyRiskWindow,
	resolvePaperDailyRisk,
} from "./daily-risk.js";
import {
	type PaperValuationInput,
	projectPaperValuation,
} from "./paper-valuation.js";

export type ReplayDailyRiskMode = "CURRENT_CLOSE" | "PREVIOUS_MARK";
export type ReplayDailyRiskPhase = "OPEN" | "BEFORE_RISK" | "PUBLISH";
const invalid = {
	ok: false,
	error: { code: "INVALID_REPLAY_DAILY_RISK" },
} as const;

/** Contrat du diagnostic 5 min : le réveil nominal suit la clôture de 1 ms. */
export function resolvePaperReplayDailyRisk(
	input: Readonly<{
		phase: ReplayDailyRiskPhase;
		currentWindow: DailyRiskWindow | null;
		currentDailyPnl: number;
		wakeAt: number;
		valuation: PaperValuationInput;
	}>,
): { ok: true; value: DailyRiskAssessment } | typeof invalid {
	const { phase, currentWindow, currentDailyPnl, wakeAt, valuation } = input;
	const day = 86_400_000;
	if (
		!["OPEN", "BEFORE_RISK", "PUBLISH"].includes(phase) ||
		!Number.isSafeInteger(wakeAt) ||
		wakeAt < 1 ||
		wakeAt % 300_000 !== 1 ||
		!Number.isFinite(currentDailyPnl) ||
		valuation.asOf !== wakeAt
	)
		return invalid;
	if (
		currentWindow &&
		(!Number.isSafeInteger(currentWindow.utcDayStart) ||
			currentWindow.utcDayStart < 0 ||
			currentWindow.utcDayStart % day !== 0 ||
			currentWindow.utcDayStart > wakeAt ||
			!Number.isFinite(currentWindow.openingEquity))
	)
		return invalid;
	// Seule OPEN peut changer la base, avant de régler l'ordre de la veille.
	if (
		phase !== "OPEN" &&
		currentWindow?.utcDayStart !== Math.floor(wakeAt / day) * day
	)
		return invalid;
	const mark = valuation.mark;
	if (mark === null) {
		if (
			phase !== "OPEN" ||
			valuation.positionQuantity !== 0 ||
			currentWindow !== null
		)
			return invalid;
	} else if (
		mark.timeframe !== "FIVE_MINUTE" ||
		mark.source !== "HYPERLIQUID_CANDLE_CLOSE" ||
		mark.candleClosedAt !== wakeAt - 1 - (phase === "OPEN" ? 300_000 : 0)
	)
		return invalid;
	const projected = projectPaperValuation(valuation);
	if (!projected.ok || projected.value.equity === null) return invalid;
	const { window, dailyPnl } = resolvePaperDailyRisk(
		currentWindow,
		currentDailyPnl,
		wakeAt,
		projected,
	);
	if (!window || !Number.isFinite(dailyPnl)) return invalid;
	return { ok: true, value: { window, dailyPnl } };
}
