import { validatePassiveOrder } from "./paper-passive-order.js";
import type {
	PassiveAdmission,
	PassiveAdmissionInput,
	PassiveExposureInput,
	PassiveReservation,
	PassiveSettlementInput,
	PassiveSettlementVerdict,
} from "./paper-passive-runtime.types.js";

export function resolvePassiveReservation({
	currentQuantity: q,
	projectedQuantity: p,
	mark,
	limitPrice,
}: PassiveExposureInput): PassiveReservation | null {
	if (
		![q, p, mark, limitPrice].every(Number.isFinite) ||
		mark <= 0 ||
		limitPrice <= 0
	)
		return null;
	const current = Math.abs(q) * mark;
	const reduction =
		Math.abs(p) <= 1e-12 ||
		(Math.sign(q) === Math.sign(p) && Math.abs(p) <= Math.abs(q));
	const contribution = reduction
		? current
		: Math.max(current, Math.abs(p) * Math.max(mark, limitPrice));
	return Number.isFinite(contribution)
		? { current, contribution, additional: contribution - current }
		: null;
}
export function resolvePassiveAdmission(
	i: PassiveAdmissionInput,
): PassiveAdmission {
	const { order: o, portfolio: b } = i;
	if (i.pending) return { ok: false, reason: "PENDING_ORDER_EXISTS" };
	const error = validatePassiveOrder(o);
	if (error)
		return {
			ok: false,
			reason:
				error.reason === "INVALID_LIMIT_PRICE" ||
				error.reason === "INVALID_TIME"
					? error.reason
					: "INVALID_ORDER",
		};
	if (o.intervalMs !== 300000) return { ok: false, reason: "INVALID_TIME" };
	if (
		!i.approved ||
		!i.canTrade ||
		![i.session, i.cycleId, i.decisionId].every((s) => s.trim()) ||
		![i.feeBps, i.makerFeeBps, i.slippageBps].every(
			(n) => Number.isFinite(n) && n >= 0 && n < 10000,
		) ||
		![b.cash, b.averagePrice].every((n) => Number.isFinite(n) && n >= 0) ||
		(b.positionQuantity === 0) !== (b.averagePrice === 0)
	)
		return { ok: false, reason: "INVALID_ORDER" };
	const q = b.positionQuantity;
	if (q !== 0 && o.priorStop?.side !== (q > 0 ? "LONG" : "SHORT"))
		return { ok: false, reason: "MISSING_PRIOR_STOP" };
	if (q === 0 && o.priorStop !== null)
		return { ok: false, reason: "INVALID_ORDER" };
	const projectedQuantity = q + (o.side === "BUY" ? o.quantity : -o.quantity);
	const reservation = resolvePassiveReservation({
		currentQuantity: q,
		projectedQuantity,
		mark: i.mark,
		limitPrice: o.limitPrice,
	});
	if (
		!reservation ||
		!Number.isFinite(i.availableExposure) ||
		reservation.additional > Math.max(0, i.availableExposure) ||
		(!i.allowShort &&
			(projectedQuantity < -1e-12 ||
				(o.side === "BUY" &&
					o.quantity * o.limitPrice * (1 + i.makerFeeBps / 10000) >
						b.cash + Math.max(1, b.cash) * Number.EPSILON * 16)))
	)
		return { ok: false, reason: "INVALID_RESERVATION" };
	return { ok: true, reservation };
}
export function verifyPassiveSettlement({
	admission: i,
	proof: p,
	expectedPortfolio: b,
}: PassiveSettlementInput): PassiveSettlementVerdict {
	const o = i.order,
		f = p.fill,
		at = o.decisionClose + o.intervalMs;
	const valid =
		resolvePassiveAdmission(i).ok &&
		i.session === p.session &&
		i.cycleId === p.cycleId &&
		o.productId === p.productId &&
		o.side === p.side &&
		f.clientOrderId === o.clientOrderId &&
		f.fillId === `paper:${o.clientOrderId}:${at}` &&
		f.exchangeOrderId === `paper:${o.clientOrderId}` &&
		f.quantity === o.quantity &&
		f.price === o.limitPrice &&
		f.fee === o.limitPrice * o.quantity * (i.makerFeeBps / 10000) &&
		f.executedAt === at &&
		[b.cash, b.positionQuantity, b.averagePrice].every(Number.isFinite) &&
		b.cash >= 0 &&
		b.averagePrice >= 0 &&
		p.portfolio.cash === b.cash &&
		p.portfolio.positionQuantity === b.positionQuantity &&
		p.portfolio.averagePrice === b.averagePrice;
	return valid ? { ok: true } : { ok: false, reason: "INVALID_FILL_PROOF" };
}
