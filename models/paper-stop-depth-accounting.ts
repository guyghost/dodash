import { near } from "./paper-stop-depth-settlement.book.js";
import type {
	StopDepthSettlementState as State,
	StopDepthExit,
	StopDepthFill,
} from "./paper-stop-depth-settlement.types.js";
export function depthExits(s: Pick<State, "observers">) {
	const exits: StopDepthExit[] = [];
	for (const { contact: c, position: p, misses } of Object.values(s.observers))
		if (p && c && c.vwap !== null && !misses)
			exits.push(
				Object.freeze({
					productId: p.productId,
					side: "LONG",
					enteredAt: p.enteredAt,
					stop: p.stop,
					quantity: p.quantity,
					vwap: c.vwap,
					receivedAt: c.receivedAt,
				}),
			);
	return Object.freeze(exits);
}
export function verifyDepthFills(
	s: Pick<State, "observers" | "pockets" | "exits">,
	fills: readonly StopDepthFill[],
) {
	if (!Array.isArray(fills) || fills.length !== s.exits.length) return null;
	const pockets = { ...s.pockets },
		verified: StopDepthFill[] = [];
	for (const x of s.exits) {
		const p = pockets[x.productId]!,
			f: StopDepthFill | undefined = fills.find(
				(y) => y?.productId === x.productId,
			);
		const n = x.quantity * x.vwap,
			fee = n * 0.0006,
			cash = p.portfolio.cash + n - fee,
			realized =
				p.realizedPnl + (x.vwap - p.portfolio.averagePrice) * x.quantity - fee;
		if (
			f?.side !== "SELL" ||
			f.price !== x.vwap ||
			f.quantity !== x.quantity ||
			f.lastTradeAt !== x.receivedAt ||
			!(f.fee > 0) ||
			!near(f.fee, fee) ||
			!near(f.cash, cash) ||
			!near(f.equity, cash) ||
			!near(f.realizedPnl, realized) ||
			!near(f.fees, p.fees + fee) ||
			!near(f.lastDailyPnl, cash - p.dailyRiskWindow.openingEquity)
		)
			return null;
		verified.push(Object.freeze({ ...f }));
		pockets[x.productId] = Object.freeze({
			...p,
			portfolio: Object.freeze({
				cash: f.cash,
				positionQuantity: 0,
				averagePrice: 0,
			}),
			enteredAt: null,
			protection: null,
			lastTradeAt: f.lastTradeAt,
			fees: f.fees,
			realizedPnl: f.realizedPnl,
			lastDailyPnl: f.lastDailyPnl,
		});
	}
	const all = Object.values(s.observers);
	const code = all.some((o) => o.misses || !o.samples || o.nextAt !== null)
		? "INCOMPLETE"
		: all.some((o) => o.contact?.vwap === null)
			? "INSUFFICIENT_DEPTH"
			: "READY";
	return {
		code,
		pockets: Object.freeze(pockets),
		fills: Object.freeze(verified),
	} as const;
}
