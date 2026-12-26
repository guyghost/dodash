import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import type {
	StopDepthBook,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
export const close15 = 1798028100000;
export const near = (a: number, b: number) =>
	Number.isFinite(a) && Math.abs(a - b) <= 1e-9;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const time = (n: number | null): n is number =>
	n !== null && Number.isSafeInteger(n) && n >= 0;
const day = Math.floor(close15 / 86400000) * 86400000;
export function validPocketAmounts(
	p: StopDepthPocket,
	b: StopDepthBook,
	id: string,
	utcDayStart: number,
	exposure: number,
	tradeCutoff = b.closeAt,
) {
	if (
		!p?.portfolio ||
		!p.previousMark ||
		!p.dailyRiskWindow ||
		p.productId !== id ||
		p.version !== 1 ||
		p.configHash !== b.configHash ||
		p.arm !== "C" ||
		p.closeAt !== b.closeAt ||
		p.revision !== b.revision
	)
		return false;
	const { cash, positionQuantity: q, averagePrice: a } = p.portfolio,
		{ price } = p.previousMark;
	if (
		!Number.isFinite(cash) ||
		cash < 0 ||
		!Number.isFinite(q) ||
		!Number.isFinite(p.fees) ||
		p.fees < 0 ||
		!Number.isFinite(p.realizedPnl) ||
		!positive(price) ||
		p.previousMark.candleClosedAt !== b.closeAt ||
		p.dailyRiskWindow.utcDayStart !== utcDayStart ||
		!positive(p.dailyRiskWindow.openingEquity) ||
		!near(b.exposure[id]!, exposure) ||
		!near(b.equity[id]!, cash + q * price) ||
		!near(p.lastDailyPnl, b.equity[id]! - p.dailyRiskWindow.openingEquity) ||
		!near(cash + q * a, 10000 + p.realizedPnl) ||
		(p.lastTradeAt !== null &&
			(!time(p.lastTradeAt) || p.lastTradeAt > tradeCutoff))
	)
		return false;
	return true;
}
function valid(p: StopDepthPocket, b: StopDepthBook, id: string) {
	if (!p?.portfolio || !p.previousMark) return false;
	const { positionQuantity: q, averagePrice: a } = p.portfolio,
		{ pending: o, protection: r } = p;
	if (q < 0 || !validPocketAmounts(p, b, id, day, q * p.previousMark.price))
		return false;
	if (
		o !== null &&
		(b.revision === 15 ||
			!o ||
			o.type !== "LIMIT" ||
			o.side !== "SELL" ||
			o.quantity !== q ||
			q === 0 ||
			o.productId !== id ||
			o.limitPrice === null ||
			!positive(o.limitPrice))
	)
		return false;
	return q === 0
		? a === 0 && p.enteredAt === null && r === null
		: positive(a) &&
				time(p.enteredAt) &&
				p.lastTradeAt !== null &&
				p.enteredAt <= p.lastTradeAt &&
				r?.side === "LONG" &&
				r.enteredAt === p.enteredAt &&
				r.averagePrice === a &&
				positive(r.stopLossPrice);
}
function follows(p: StopDepthPocket, prior: StopDepthPocket) {
	if (
		p.dailyRiskWindow.openingEquity !== prior.dailyRiskWindow.openingEquity ||
		p.fees < prior.fees
	)
		return false;
	if (p.lastTradeAt !== prior.lastTradeAt)
		return (
			p.lastTradeAt !== null &&
			p.lastTradeAt >= prior.closeAt &&
			p.lastTradeAt > (prior.lastTradeAt ?? -1) &&
			p.fees > prior.fees &&
			(p.enteredAt === null ||
				p.enteredAt === prior.enteredAt ||
				p.enteredAt >= prior.closeAt)
		);
	return (
		p.enteredAt === prior.enteredAt &&
		p.portfolio.positionQuantity === prior.portfolio.positionQuantity &&
		p.portfolio.averagePrice === prior.portfolio.averagePrice &&
		near(p.portfolio.cash, prior.portfolio.cash) &&
		near(p.fees, prior.fees) &&
		near(p.realizedPnl, prior.realizedPnl)
	);
}
export function readPockets(
	b: StopDepthBook,
	revision: number,
	prior?: Readonly<Record<string, StopDepthPocket>>,
) {
	if (
		b?.version !== 1 ||
		b.arm !== "C" ||
		b.configHash !== ABC_PROTOCOL.arms.C.configHash ||
		b.revision !== revision ||
		b.closeAt !== close15 + (revision - 15) * 300000 ||
		![b.pockets, b.equity, b.exposure].every(
			(map) => map && Object.keys(map).length === 4,
		)
	)
		return null;
	const result: Record<string, StopDepthPocket> = {};
	for (const id of ABC_PROTOCOL.products) {
		const p = b.pockets[id];
		if (
			!p ||
			!valid(p, b, id) ||
			(prior && (!prior[id] || !follows(p, prior[id])))
		)
			return null;
		result[id] = freezePocket(p);
	}
	return Object.freeze(result);
}
export function freezePocket(p: StopDepthPocket) {
	const {
		version,
		arm,
		configHash,
		closeAt,
		revision,
		productId,
		portfolio,
		fees,
		realizedPnl,
		lastTradeAt,
		lastDailyPnl,
		enteredAt,
		dailyRiskWindow,
		previousMark,
		protection,
		pending,
	} = p;
	return Object.freeze({
		version,
		arm,
		configHash,
		closeAt,
		revision,
		productId,
		fees,
		realizedPnl,
		lastTradeAt,
		lastDailyPnl,
		enteredAt,
		portfolio: Object.freeze({ ...portfolio }),
		dailyRiskWindow: Object.freeze({ ...dailyRiskWindow }),
		previousMark: Object.freeze({ ...previousMark }),
		protection: protection && Object.freeze({ ...protection }),
		pending: pending && Object.freeze({ ...pending }),
	});
}
