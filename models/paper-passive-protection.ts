export type PassiveProtectionMode = "FILL_PRICE" | "SETTLEMENT_CLOSE";

type SettlementCandle = Readonly<{
	start: number;
	open: number;
	high: number;
	low: number;
	close: number;
}>;

/** Ancre de protection uniquement : le broker a déjà réglé la limite à son prix. */
export function resolvePassiveProtectionAnchor(
	input: Readonly<{
		mode: PassiveProtectionMode;
		decisionClose: number;
		intervalMs: number;
		executedAt: number;
		fillPrice: number;
		settlementCandle: SettlementCandle;
	}>,
) {
	const {
		mode,
		decisionClose,
		intervalMs,
		executedAt,
		fillPrice,
		settlementCandle: c,
	} = input;
	if (
		(mode !== "FILL_PRICE" && mode !== "SETTLEMENT_CLOSE") ||
		intervalMs !== 300_000 ||
		!Number.isSafeInteger(decisionClose) ||
		decisionClose < 0 ||
		!Number.isSafeInteger(executedAt) ||
		executedAt !== decisionClose + intervalMs ||
		!c ||
		c.start !== decisionClose ||
		![fillPrice, c.open, c.high, c.low, c.close].every(
			(price) => Number.isFinite(price) && price > 0,
		) ||
		c.low > Math.min(c.open, c.close) ||
		c.high < Math.max(c.open, c.close)
	)
		return { kind: "INVALID", code: "INVALID_PASSIVE_ANCHOR" } as const;
	// L'entrée est datée de la fin de cette bougie : exclure ses mèches de l'ancre.
	const close = mode === "SETTLEMENT_CLOSE" ? c.close : fillPrice;
	return {
		kind: "ANCHOR",
		candle: { start: c.start, high: close, low: close, close },
	} as const;
}
