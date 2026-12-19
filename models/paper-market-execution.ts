export type PaperMarketMode = "NEXT_OPEN" | "PAPER_WAKE";

/** Résout un MARKET déjà approuvé. NEXT_OPEN ne consulte aucune donnée future. */
export function resolvePaperMarketExecution(
	input: Readonly<{
		mode: PaperMarketMode;
		decisionClose: number;
		decisionPrice: number;
		wakeAt: number;
		intervalMs: number;
	}>,
) {
	const { mode, decisionClose, decisionPrice, wakeAt, intervalMs } = input;
	if (mode === "NEXT_OPEN") return { kind: "NEXT_OPEN" } as const;
	if (mode !== "PAPER_WAKE")
		return { kind: "INVALID", code: "INVALID_MARKET_MODE" } as const;
	if (
		intervalMs !== 300000 ||
		!Number.isSafeInteger(decisionClose) ||
		decisionClose < 0 ||
		!Number.isSafeInteger(decisionClose + intervalMs) ||
		!Number.isSafeInteger(wakeAt) ||
		wakeAt < decisionClose ||
		wakeAt >= decisionClose + intervalMs
	)
		return { kind: "INVALID", code: "INVALID_MARKET_CLOCK" } as const;
	if (!Number.isFinite(decisionPrice) || decisionPrice <= 0)
		return { kind: "INVALID", code: "INVALID_MARKET_PRICE" } as const;
	return {
		kind: "EXECUTE_NOW",
		referencePrice: decisionPrice,
		executedAt: wakeAt,
	} as const;
}
