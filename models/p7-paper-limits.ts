// Offline B2 only. Never replace the two-product shadow protocol.
const products = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
const dayMs = 86400000;
type Mark = Readonly<{
	productId: string;
	closeAt: number;
	previousCloseAt: number;
	close: number;
	previousClose: number;
	cash: number;
	positionQuantity: number;
}>;
export type P7PaperDay = Readonly<{
	closeAt: number;
	products: readonly string[];
	marks: readonly Mark[];
}>;
type Buy = Readonly<{
	productId: string;
	quantity: number;
	price: number;
	fee: number;
}>;
type Settlement = Buy & Readonly<{ closeAt: number; side: "BUY" | "SELL" }>;
const positive = (x: number) => Number.isFinite(x) && x > 0;
const nonnegative = (x: number) => Number.isFinite(x) && x >= 0;

/** One simultaneous pre-trade mark per product, in deterministic sum order. */
export function openP7PaperDay(day: P7PaperDay) {
	const { closeAt, marks } = day;
	if (
		!Number.isSafeInteger(closeAt) ||
		closeAt % dayMs !== 0 ||
		day.products.length !== products.length ||
		marks.length !== products.length
	)
		return null;
	const slots = [];
	let pnl = 0,
		equity = 0,
		gross = 0;
	for (const [i, id] of products.entries()) {
		const mark = marks.find((m) => m.productId === id);
		if (
			day.products[i] !== id ||
			!mark ||
			mark.closeAt !== closeAt ||
			mark.previousCloseAt !== closeAt - dayMs ||
			!positive(mark.close) ||
			!positive(mark.previousClose) ||
			!nonnegative(mark.cash) ||
			!nonnegative(mark.positionQuantity)
		)
			return null;
		const value = mark.close * mark.positionQuantity;
		const local = mark.cash + value;
		if (!positive(local)) return null;
		pnl += mark.positionQuantity * (mark.close - mark.previousClose);
		equity += local;
		gross += value;
		slots.push({ ...mark, value, equity: local });
	}
	return Number.isFinite(pnl) && positive(equity)
		? { pnl, equity, gross, slots }
		: null;
}

/** Only for an individually approved purchase. Sales keep the existing risk path. */
export function resolveP7PaperLimits(
	input: P7PaperDay &
		Readonly<{
			proposedBuy: Buy;
			committed: readonly Settlement[];
			killSwitch: boolean;
		}>,
) {
	if (input.killSwitch !== false) return "KILL_SWITCH";
	const day = openP7PaperDay(input);
	const buy = input.proposedBuy;
	const index =
		day?.slots.findIndex((m) => m.productId === buy.productId) ?? -1;
	const slot = day?.slots[index];
	if (
		!day ||
		!slot ||
		!positive(buy.quantity) ||
		!positive(buy.price) ||
		buy.price < slot.close ||
		!nonnegative(buy.fee)
	)
		return "INVALID_SNAPSHOT";
	let costs = 0,
		gross = day.gross,
		last = -1;
	// At most one decision per sleeve, in B2 order. Do not remark any quantity twice.
	for (const fill of input.committed) {
		const i = day.slots.findIndex((m) => m.productId === fill.productId);
		const m = day.slots[i];
		if (
			!m ||
			i <= last ||
			i >= index ||
			fill.closeAt !== input.closeAt ||
			!positive(fill.quantity) ||
			!positive(fill.price) ||
			!nonnegative(fill.fee) ||
			(fill.side !== "SELL" && fill.side !== "BUY")
		)
			return "INVALID_SNAPSHOT";
		const delta = fill.side === "BUY" ? fill.quantity : -fill.quantity;
		const slippage = delta * (fill.price - m.close);
		if (
			!nonnegative(slippage) ||
			!nonnegative(m.positionQuantity + delta) ||
			!nonnegative(m.cash - (delta * fill.price + fill.fee))
		)
			return "INVALID_SNAPSHOT";
		costs += slippage + fill.fee;
		gross += delta * m.close;
		last = i;
	}
	const debit = buy.quantity * buy.price + buy.fee;
	const value = buy.quantity * slot.close;
	const cost = buy.quantity * (buy.price - slot.close) + buy.fee;
	if (
		![
			costs,
			gross,
			debit,
			value,
			cost,
			day.pnl - costs,
			gross + value,
			slot.value + value,
		].every(Number.isFinite)
	)
		return "INVALID_SNAPSHOT";
	if (day.pnl - costs <= -2500) return "CONSOLIDATED_DAILY_LOSS_LIMIT";
	if (debit > slot.cash || slot.value + value > slot.equity - cost)
		return "LOCAL_EQUITY_LIMIT";
	if (gross + value > day.equity - costs - cost) return "GROSS_EQUITY_LIMIT";
	return "ALLOW";
}
