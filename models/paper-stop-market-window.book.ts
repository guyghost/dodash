import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import { resolvePassiveReservation } from "./paper-passive-runtime.js";
import {
	freezePocket,
	validPocketAmounts,
} from "./paper-stop-depth-settlement.book.js";
import type {
	StopDepthBook,
	StopDepthPocket,
} from "./paper-stop-depth-settlement.types.js";
import {
	initialPaperStopObserver,
	type PaperStopObserverState,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";

const positive = (v: number) => Number.isFinite(v) && v > 0;
function contribution(p: StopDepthPocket) {
	const {
		pending: o,
		portfolio: { positionQuantity: q },
		previousMark: { price: mark },
	} = p;
	if (o === null) return Math.abs(q) * mark;
	if (
		o?.type !== "LIMIT" ||
		o.productId !== p.productId ||
		!positive(o.quantity) ||
		o.limitPrice === null ||
		!positive(o.limitPrice) ||
		(o.side !== "SELL" && o.side !== "BUY")
	)
		return NaN;
	return (
		resolvePassiveReservation({
			currentQuantity: q,
			projectedQuantity: q + (o.side === "BUY" ? o.quantity : -o.quantity),
			limitPrice: o.limitPrice,
			mark,
		})?.contribution ?? NaN
	);
}
export function readWindowPockets(
	b: StopDepthBook,
	closeAt: number,
	publishedAt: number,
) {
	return readMarketPockets(b, closeAt, publishedAt, 12);
}
export function readMarketPockets(
	b: StopDepthBook,
	closeAt: number,
	publishedAt: number,
	revision: number,
) {
	if (
		b?.version !== 1 ||
		b.arm !== "C" ||
		b.configHash !== ABC_PROTOCOL.arms.C.configHash ||
		b.revision !== revision ||
		b.closeAt !== closeAt ||
		![b.pockets, b.equity, b.exposure].every(
			(m) => m && Object.keys(m).length === 4,
		)
	)
		return null;
	const firstSlotAt = Math.ceil((publishedAt + 1000) / 5000) * 5000;
	const pockets: Record<string, StopDepthPocket> = {},
		observers: Record<string, PaperStopObserverState> = {};
	let unsupported = false;
	for (const id of ABC_PROTOCOL.products) {
		const p = b.pockets[id];
		if (
			!p?.portfolio ||
			!p.previousMark ||
			!validPocketAmounts(
				p,
				b,
				id,
				Math.floor(closeAt / 86400000) * 86400000,
				contribution(p),
				// PAPER_WAKE exécute les ordres MARKET une milliseconde après la clôture.
				closeAt + 1,
			)
		)
			return null;
		const {
			portfolio: { positionQuantity: q, averagePrice: a },
			protection: r,
			enteredAt,
		} = p;
		pockets[id] = freezePocket(p);
		if (q === 0) {
			if (a !== 0 || r !== null || enteredAt !== null) return null;
			continue;
		}
		if (
			!positive(a) ||
			enteredAt === null ||
			!Number.isSafeInteger(enteredAt) ||
			enteredAt < 0 ||
			p.lastTradeAt === null ||
			enteredAt > p.lastTradeAt ||
			r?.side !== (q > 0 ? "LONG" : "SHORT") ||
			r.enteredAt !== enteredAt ||
			r.averagePrice !== a ||
			!positive(r.stopLossPrice)
		)
			return null;
		if (q < 0 || p.pending !== null) {
			unsupported = true;
			continue;
		}
		const o = resolvePaperStopObserver(initialPaperStopObserver(), {
			type: "START",
			start: closeAt,
			cadenceMs: 5000,
			position: {
				productId: id,
				side: "LONG",
				enteredAt,
				quantity: q,
				stop: r.stopLossPrice,
				publishedAt,
			},
		});
		if (o.status !== "watching") return null;
		// Le délai d'une seconde concerne la requête, pas l'âge du carnet ni la publication.
		observers[id] = Object.freeze({ ...o, nextAt: firstSlotAt });
	}
	return {
		unsupported,
		pockets: Object.freeze(pockets),
		observers: Object.freeze(observers),
		firstSlotAt,
	};
}
