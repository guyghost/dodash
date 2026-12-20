import { resolvePaperShortEntry } from "./paper-short-entry.js";

const variants = [
	"C",
	"BTC_RESTORE_SHORT",
	"BTC_NO_LONG",
	"XRP_NO_SHORT",
] as const;
export type PaperAssetEntryVariant = (typeof variants)[number];
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const contributors = ["breakout", "ema-cross", "rsi-reversion"];

/** Diagnostic local après dimensionnement MAX : jamais de réallocation. */
export function resolvePaperAssetEntry(
	variant: string,
	positionQuantity: number,
	order: {
		readonly productId: string;
		readonly side: string;
		readonly strategyIds: readonly string[];
	},
): "KEEP" | "OMIT_LONG" | "OMIT_SHORT" | "INVALID" {
	if (
		!variants.some((v) => v === variant) ||
		!Number.isFinite(positionQuantity) ||
		!order
	)
		return "INVALID";
	const { productId, side, strategyIds } = order;
	if (
		!products.includes(productId) ||
		(side !== "BUY" && side !== "SELL") ||
		!Array.isArray(strategyIds) ||
		strategyIds.length === 0 ||
		strategyIds.length > contributors.length
	)
		return "INVALID";
	const unique = new Set(strategyIds);
	if (unique.size !== strategyIds.length) return "INVALID";
	for (const id of unique) if (!contributors.includes(id)) return "INVALID";
	if (positionQuantity !== 0) return "KEEP";
	if (productId === "BTC-USD") {
		if (variant === "BTC_RESTORE_SHORT") return "KEEP";
		if (variant === "BTC_NO_LONG" && side === "BUY") return "OMIT_LONG";
	}
	const mode =
		variant === "XRP_NO_SHORT" && productId === "XRP-USD"
			? "LONG_ONLY"
			: "NO_SOLO_BREAKOUT_SHORT";
	return resolvePaperShortEntry(mode, positionQuantity, { side, strategyIds });
}
