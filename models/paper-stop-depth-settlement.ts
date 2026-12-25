import {
	close15,
	near,
	readPockets,
} from "./paper-stop-depth-settlement.book.js";
import type {
	StopDepthSettlementEvent as Event,
	StopDepthSettlementState as State,
	StopDepthExit,
	StopDepthFill,
} from "./paper-stop-depth-settlement.types.js";
import { resolvePaperStopMarket } from "./paper-stop-market.js";
import {
	initialPaperStopObserver,
	type PaperStopObserverState,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";
import { STOP_SETTLEMENT_HASH } from "./paper-stop-settlement.js";
export function initialStopDepthSettlement(): State {
	return Object.freeze({
		status: "idle",
		code: "IDLE",
		trialId: "",
		hash: "",
		revision: 0,
		closeAt: 0,
		publishedAt: 0,
		observers: Object.freeze({}),
		pockets: Object.freeze({}),
		exits: Object.freeze([]),
		fills: Object.freeze([]),
	});
}
const fail = (
	s: State,
	code: Extract<State["code"], `INVALID_${string}`>,
): State => Object.freeze({ ...s, status: "failed", code });
function publish(
	s: State,
	{ book, trialId, hash, publishedAt }: Extract<Event, { type: "PUBLISH" }>,
): State {
	const pockets = readPockets(book, 15);
	if (
		!pockets ||
		typeof trialId !== "string" ||
		!/^[A-Za-z0-9_-]{1,64}$/.test(trialId) ||
		hash !== STOP_SETTLEMENT_HASH[15] ||
		!Number.isSafeInteger(publishedAt) ||
		publishedAt < close15 ||
		publishedAt >= close15 + 300000
	)
		return fail(s, "INVALID_SOURCE");
	const observers: Record<string, PaperStopObserverState> = {};
	for (const { productId, portfolio, protection } of Object.values(pockets))
		if (protection) {
			const o = resolvePaperStopObserver(initialPaperStopObserver(), {
				type: "START",
				start: close15,
				cadenceMs: 5000,
				position: {
					productId,
					quantity: portfolio.positionQuantity,
					stop: protection.stopLossPrice,
					enteredAt: protection.enteredAt,
					side: "LONG",
					publishedAt,
				},
			});
			if (o.status !== "watching") return fail(s, "INVALID_SOURCE");
			observers[productId] = o;
		}
	if (!Object.keys(observers).length) return fail(s, "INVALID_SOURCE");
	return Object.freeze({
		...s,
		status: "watching",
		code: "WATCHING",
		trialId,
		hash,
		revision: 15,
		closeAt: close15,
		publishedAt,
		pockets,
		observers: Object.freeze(observers),
	});
}
function observe(
	s: State,
	e: Extract<Event, { type: "BOOK" | "MISS" }>,
): State {
	const { productId, slotAt: requestAt } = e,
		o = s.observers[productId];
	if (
		typeof productId !== "string" ||
		o?.status !== "watching" ||
		!o.position ||
		e.trialId !== s.trialId ||
		e.hash !== s.hash ||
		e.revision !== s.revision ||
		e.enteredAt !== o.position.enteredAt
	)
		return fail(s, "INVALID_BOOK");
	let next: PaperStopObserverState;
	const miss = () =>
		resolvePaperStopObserver(o, { type: "MISS", productId, requestAt });
	if (e.type === "MISS") next = miss();
	else {
		const m = resolvePaperStopMarket({
			coin: productId.slice(0, -4),
			slotAt: requestAt,
			sentAt: e.sentAt,
			receivedAt: e.receivedAt,
			previousBookAt: o.lastBookAt,
			raw: e.raw,
			quantity: null,
		});
		if (!m.ok) {
			if (!["LATE_SEND", "TIMEOUT", "STALE_BOOK"].includes(m.code))
				return fail(s, "INVALID_BOOK");
			next = miss();
		} else
			next = resolvePaperStopObserver(o, {
				type: "SAMPLE",
				productId,
				requestAt,
				book: m.book,
				bookAt: m.bookAt,
				receivedAt: e.receivedAt,
			});
	}
	if (next.status === "failed") return fail(s, "INVALID_BOOK");
	return Object.freeze({
		...s,
		observers: Object.freeze({ ...s.observers, [productId]: next }),
	});
}
function seal(s: State): State {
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
	return Object.freeze({
		...s,
		status: "pricing",
		code: "PRICING",
		exits: Object.freeze(exits),
	});
}
function settle(s: State, fills: readonly StopDepthFill[]): State {
	const invalid = () => fail(s, "INVALID_SETTLEMENT");
	if (!Array.isArray(fills) || fills.length !== s.exits.length)
		return invalid();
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
			return invalid();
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
	return Object.freeze({
		...s,
		status: code === "READY" ? "ready" : "halted",
		code,
		pockets: Object.freeze(pockets),
		fills: Object.freeze(verified),
	});
}
export function resolveStopDepthSettlement(s: State, e: Event): State {
	if (["ended", "failed", "halted"].includes(s.status))
		return e.type === "RESET" ? initialStopDepthSettlement() : s;
	if (e.type === "FAIL") return fail(s, e.code);
	if (e.type === "HALT")
		return Object.freeze({ ...s, status: "halted", code: "HALT" });
	if (s.status === "idle" && e.type === "PUBLISH") return publish(s, e);
	if (s.status === "watching") {
		if (e.type === "BOOK" || e.type === "MISS") return observe(s, e);
		if (e.type === "SEAL") return seal(s);
	}
	if (s.status === "pricing" && e.type === "SETTLED") return settle(s, e.fills);
	if (s.status === "ready" && e.type === "ADVANCE")
		return Object.freeze({ ...s, status: "advancing", code: "ADVANCING" });
	if (
		(s.status === "advancing" && e.type === "STEP_VERIFIED") ||
		(s.status === "resumed" && e.type === "NEXT_VERIFIED")
	) {
		const pockets = readPockets(e.book, s.revision + 1, s.pockets);
		if (!pockets) return fail(s, "INVALID_STEP");
		const last = e.type === "NEXT_VERIFIED";
		return Object.freeze({
			...s,
			status: last ? "ended" : "resumed",
			code: last ? "ENDED" : "RESUMED",
			pockets,
			revision: e.book.revision,
			closeAt: e.book.closeAt,
		});
	}
	return fail(s, "INVALID_SEQUENCE");
}
