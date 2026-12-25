import {
	ABC_PROTOCOL,
	paperPassiveOrderMachine,
	resolvePaperReplayPriorStop,
	resolvePassiveAdmission,
} from "@dodash/models";
import { createActor } from "xstate";

const { products, intervalMs, broker, portfolioRisk } = ABC_PROTOCOL;
const refusal = { decision: "BLOCK", reserved: null };
function matches(book, exits) {
	if (
		book?.arm !== "C" ||
		book.revision !== 15 ||
		!Number.isSafeInteger(book.closeAt) ||
		!Array.isArray(exits) ||
		exits.length !== 2
	)
		return false;
	return products.every((id) => {
		const p = book.pockets?.[id];
		if (
			p?.productId !== id ||
			p.pending !== null ||
			!p.portfolio ||
			p.previousMark?.candleClosedAt !== book.closeAt ||
			!Number.isFinite(p.previousMark.price) ||
			p.previousMark.price <= 0 ||
			!Number.isFinite(p.portfolio.positionQuantity) ||
			!Number.isFinite(p.lastDailyPnl) ||
			book.exposure?.[id] !==
				p.portfolio.positionQuantity * p.previousMark.price
		)
			return false;
		if (id === "BTC-USD" || id === "SOL-USD")
			return (
				p.portfolio.positionQuantity === 0 &&
				p.protection === null &&
				p.enteredAt === null
			);
		const e = exits.find((x) => x?.productId === id);
		return (
			e?.side === "LONG" &&
			e.revision === 15 &&
			e.generation === 1 &&
			e.enteredAt === book.closeAt &&
			e.enteredAt === p.enteredAt &&
			p.protection?.side === "LONG" &&
			p.protection.enteredAt === e.enteredAt &&
			e.stop === p.protection.stopLossPrice &&
			e.stop < p.previousMark.price &&
			e.quantity === p.portfolio.positionQuantity &&
			e.quantity > 0 &&
			e.vwap > 0 &&
			e.vwap <= e.stop &&
			e.slotAt === book.closeAt + intervalMs &&
			e.bookAt === e.slotAt + 5 &&
			e.receivedAt === e.slotAt + (id === "ETH-USD" ? 30 : 40)
		);
	});
}
// These execution candles belong solely to isolated counterfactual parents.
// A stop-touch at the due close does not depend on either later sale price.
function observe(variant, order, mark) {
	if (variant === "RETAINED") return { kind: "MISSING" };
	if (variant === "AMBIGUOUS") return { kind: "AMBIGUOUS" };
	const low =
		variant === "PRIOR_STOP"
			? order.priorStop.stopLossPrice
			: variant === "FILLED"
				? order.limitPrice
				: mark;
	return {
		kind: "UNIQUE",
		candle: {
			productId: order.productId,
			intervalMs,
			start: order.decisionClose,
			open: mark,
			high: mark,
			low,
			close: mark,
		},
	};
}
export function resolveParent(variant, book, exits) {
	if (!matches(book, exits)) return { ...refusal };
	if (variant === "NONE") return { decision: "NONE", reserved: 0 };
	if (
		!["PRIOR_STOP", "RETAINED", "AMBIGUOUS", "FILLED", "EXPIRED"].includes(
			variant,
		)
	)
		return { ...refusal };
	const independent = variant === "RETAINED",
		productId = independent ? "BTC-USD" : "ETH-USD";
	const pocket = book.pockets[productId],
		mark = pocket.previousMark.price;
	const exit = exits.find((e) => e.productId === "ETH-USD");
	const decisionClose = independent ? exit.slotAt : book.closeAt;
	const parentId = `P2.1q:${variant}:${productId}:${decisionClose}`;
	const order = {
		clientOrderId: parentId,
		productId,
		side: "BUY",
		quantity: 0.01,
		limitPrice: independent ? mark * 0.99 : (mark + exit.stop) / 2,
		decisionClose,
		intervalMs,
		priorStop: independent
			? null
			: { side: exit.side, stopLossPrice: exit.stop },
	};
	const availableExposure =
		portfolioRisk.maxGrossExposure -
		products.reduce((s, id) => s + book.exposure[id], 0);
	const admission = resolvePassiveAdmission({
		...broker,
		order,
		session: "P2.1q",
		cycleId: String(decisionClose),
		decisionId: parentId,
		portfolio: pocket.portfolio,
		pending: pocket.pending,
		approved: true,
		canTrade: true,
		allowShort: false,
		mark,
		availableExposure,
	});
	if (!admission.ok || !(admission.reservation.additional > 0))
		return { ...refusal };
	const actor = createActor(paperPassiveOrderMachine, { input: order }).start();
	try {
		const observedAt = independent
			? Math.max(...exits.map((e) => e.receivedAt))
			: exit.slotAt;
		const observation = observe(variant, order, mark);
		actor.send({ type: "CANDLE_OBSERVED", observation, observedAt });
		if (variant === "FILLED" && actor.getSnapshot().matches("settling"))
			actor.send({
				type: "FILL_CONFIRMED",
				fill: {
					clientOrderId: parentId,
					quantity: order.quantity,
					price: order.limitPrice,
					executedAt: order.decisionClose + intervalMs,
				},
			});
		const {
			value: state,
			context: { resolution },
		} = actor.getSnapshot();
		const proof = {
			parentId,
			order,
			enteredAt: pocket.enteredAt,
			observation,
			observedAt,
			state,
			resolution,
			reserved: admission.reservation.additional,
		};
		if (independent && state === "pending" && resolution.kind === "WAIT")
			return { ...proof, decision: "RETAIN" };
		if (
			variant === "PRIOR_STOP" &&
			state === "cancelled" &&
			resolution.reason === "PRIOR_STOP"
		) {
			const reduce = resolvePaperReplayPriorStop({
				mode: "STOP_FIRST",
				resolution,
				parent: order,
				positionQuantity: pocket.portfolio.positionQuantity,
			});
			if (
				reduce.kind === "REDUCE" &&
				reduce.intent.side === "SELL" &&
				reduce.intent.quantity === exit.quantity
			)
				return {
					...proof,
					decision: "CANCEL",
					released: proof.reserved,
					reserved: 0,
					intent: reduce.intent,
				};
		}
		return { ...proof, decision: "BLOCK" };
	} finally {
		actor.stop();
	}
}
