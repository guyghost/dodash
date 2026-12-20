import type {
	PaperOpenPositionExitDecision,
	PaperPolicySignal,
} from "./paper-signal-policy.js";

/** Simulation historique uniquement : la politique ordinaire a déjà arbitré la sortie. */
export function resolvePaperImmediateTakeProfit<
	TSignal extends PaperPolicySignal,
>(
	mode: string,
	decision: PaperOpenPositionExitDecision<TSignal>,
): PaperOpenPositionExitDecision<TSignal> | "INVALID" {
	if ((mode !== "C" && mode !== "TP_MARKET") || !decision) return "INVALID";
	if (decision.kind === "FILTER_SIGNALS") return decision;
	if (decision.kind !== "EXIT") return "INVALID";
	if (decision.reasonCode !== "PAPER_TAKE_PROFIT") return decision;
	const { side, quantity, forceMarketExecution, wickTakeProfitPrice } =
		decision;
	if (
		(side !== "BUY" && side !== "SELL") ||
		!Number.isFinite(quantity) ||
		quantity <= 0 ||
		forceMarketExecution !== false ||
		(wickTakeProfitPrice !== null &&
			(!Number.isFinite(wickTakeProfitPrice) || wickTakeProfitPrice <= 0))
	)
		return "INVALID";
	return mode === "C"
		? decision
		: Object.freeze({
				...decision,
				forceMarketExecution: true,
				wickTakeProfitPrice: null,
			});
}
