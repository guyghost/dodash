import { createClientOrderId, createOrderIntent } from "@dodash/domain";
import {
	ABC_PROTOCOL,
	normalizePaperPositionProtection,
	type ParityRow,
	resolveDailyRiskWindow,
	resolvePaperStopMarket,
	resolvePassiveReservation,
} from "@dodash/models";
import type { PaperAbcBook as Book } from "./abc-book.types.js";
import {
	executeAutonomousDepthSale,
	sameDepthValue as same,
} from "./depth-settlement.js";
import type { PaperAbcProductState as Pocket } from "./replay.js";

const {
	products,
	intervalMs,
	initialUsdPerProduct: initialCapital,
} = ABC_PROTOCOL;
export type AutonomousQuote = Readonly<{
	productId: string;
	slotAt: number;
	sentAt: number;
	receivedAt: number;
	raw: unknown;
}>;
export type AutonomousStep = Readonly<{
	book: Book;
	decisions: readonly ParityRow[];
	operations: readonly unknown[];
	omissions: readonly unknown[];
}>;
function check(ok: unknown, code = "UNSUPPORTED_BOOK"): asserts ok {
	if (!ok) throw Error(code);
}
const near = (a: number, b: number) =>
	Number.isFinite(a) && Math.abs(a - b) <= 1e-9;
const positive = (v: number) => Number.isFinite(v) && v > 0;

// A pending intent is restorable only at its own native decision. A held
// reservation is not a fill. Never release another pocket's headroom.
function exposure(p: Pocket) {
	const {
		pending: o,
		portfolio: { positionQuantity: q },
		previousMark: { price: mark },
	} = p;
	if (o === null) return q * mark;
	check(
		o &&
			(o.side === "BUY" || o.side === "SELL") &&
			Array.isArray(o.strategyIds),
	);
	const start = p.closeAt - intervalMs,
		decision = `${p.runId}:decision:${start}`;
	const key = createClientOrderId("parity", `${p.runId}:${start}`, decision, 0);
	check(
		key.ok &&
			o.clientOrderId === key.value &&
			o.decisionId === decision &&
			o.productId === p.productId &&
			o.type === "LIMIT" &&
			o.limitPrice !== null &&
			createOrderIntent(o).ok,
	);
	const projectedQuantity = q + (o.side === "BUY" ? o.quantity : -o.quantity);
	check(projectedQuantity >= -1e-12);
	const held = resolvePassiveReservation({
		currentQuantity: q,
		projectedQuantity,
		mark,
		limitPrice: o.limitPrice,
	});
	check(held);
	return held.contribution;
}
function validate(b: Book) {
	check(
		b?.arm === "C" &&
			b.configHash === ABC_PROTOCOL.arms.C.configHash &&
			b.version === 1 &&
			Number.isSafeInteger(b.closeAt) &&
			b.closeAt % intervalMs === 0 &&
			Number.isSafeInteger(b.revision) &&
			b.revision > 0,
	);
	for (const id of products) {
		const p = b.pockets[id];
		check(
			p &&
				p.productId === id &&
				p.runId === `parity:${id}` &&
				p.revision === b.revision &&
				p.closeAt === b.closeAt &&
				p.configHash === b.configHash &&
				p.arm === "C",
		);
		const {
			portfolio: { positionQuantity: q, cash, averagePrice: a },
			enteredAt,
			protection: r,
			previousMark: { price: mark },
			dailyRiskWindow: w,
		} = p;
		check(
			positive(mark) &&
				p.previousMark.candleClosedAt === b.closeAt &&
				Number.isFinite(q) &&
				q >= 0 &&
				cash >= 0 &&
				Number.isFinite(p.fees) &&
				p.fees >= 0 &&
				positive(w.openingEquity) &&
				near(cash + q * a, initialCapital + p.realizedPnl) &&
				near(b.equity[id]!, cash + q * mark) &&
				near(p.lastDailyPnl, b.equity[id]! - w.openingEquity) &&
				near(b.exposure[id]!, exposure(p)),
		);
		if (q === 0) check(a === 0 && r === null && enteredAt === null);
		else
			check(
				positive(a) &&
					r?.side === "LONG" &&
					normalizePaperPositionProtection(r) &&
					r.averagePrice === a &&
					enteredAt !== null &&
					enteredAt === r.enteredAt &&
					p.lastTradeAt !== null &&
					enteredAt <= p.lastTradeAt,
			);
	}
}
// A contact can arrive after midnight but before the midnight candidate.
// Open *all* four windows on the last accepted marks, before charging a fee.
function roll(b: Book, at: number): Book {
	const pockets = { ...b.pockets };
	for (const id of products) {
		const p = pockets[id]!;
		const { window, dailyPnl } = resolveDailyRiskWindow(
			p.dailyRiskWindow,
			at,
			b.equity[id]!,
		);
		check(window.utcDayStart >= p.dailyRiskWindow.utcDayStart, "INVALID_TIME");
		if (window !== p.dailyRiskWindow)
			pockets[id] = { ...p, dailyRiskWindow: window, lastDailyPnl: dailyPnl };
	}
	return { ...b, pockets };
}
export function autonomousSale(source: Book, quote: AutonomousQuote) {
	validate(source);
	const { productId, slotAt, sentAt, receivedAt, raw } = quote;
	const p = source.pockets[productId];
	check(p?.protection && p.enteredAt !== null && p.lastTradeAt !== null);
	const stop = p.protection.stopLossPrice,
		quantity = p.portfolio.positionQuantity;
	const market = resolvePaperStopMarket({
		coin: productId.slice(0, -4),
		slotAt,
		sentAt,
		receivedAt,
		raw,
		quantity,
		previousBookAt: null,
	});
	check(
		market.ok &&
			slotAt > source.closeAt &&
			receivedAt > p.lastTradeAt &&
			receivedAt < source.closeAt + intervalMs + 110000,
		"INVALID_SOURCE",
	);
	if (market.book.bids[0]!.price > stop) return { book: source, fill: null };
	const vwap = market.sellVwap;
	check(vwap !== null, "INSUFFICIENT_DEPTH");
	const prior = roll(source, receivedAt),
		old = prior.pockets[productId]!;
	// A native pending order cannot have filled before its due close. At/after
	// that close its candle outcome is uncertain; do not assume cancellation.
	if (old.pending) check(receivedAt < old.closeAt + intervalMs);
	const book = old.pending
		? {
				...prior,
				pockets: { ...prior.pockets, [productId]: { ...old, pending: null } },
			}
		: prior;
	const result = executeAutonomousDepthSale(book, {
		productId,
		side: "LONG",
		enteredAt: p.enteredAt,
		quantity,
		stop,
		vwap,
		receivedAt,
	});
	const f = result.fill,
		notional = quantity * vwap,
		fee = notional * 0.0006,
		cash = p.portfolio.cash + notional - fee;
	check(
		f.price === vwap &&
			f.quantity === quantity &&
			f.lastTradeAt === receivedAt &&
			f.fee > 0 &&
			near(f.fee, fee) &&
			near(f.cash, cash) &&
			near(f.equity, cash) &&
			near(f.fees, p.fees + fee) &&
			near(
				f.realizedPnl,
				p.realizedPnl + (vwap - p.portfolio.averagePrice) * quantity - fee,
			) &&
			near(f.lastDailyPnl, cash - old.dailyRiskWindow.openingEquity),
		"INVALID_SETTLEMENT",
	);
	validate(result.book);
	return result;
}

// A real native close of the very same sold position is the only concurrent
// financial leg that can be discarded. An unrelated trade, expiring limit or
// fresh reservation needs a new risk decision and therefore conflicts.
function compatible(old: Pocket, next: Pocket, row: ParityRow, sold: boolean) {
	if (next.pending || old.pending) return false;
	if (
		same(old.portfolio, next.portfolio) &&
		old.lastTradeAt === next.lastTradeAt &&
		old.enteredAt === next.enteredAt &&
		old.fees === next.fees &&
		old.realizedPnl === next.realizedPnl
	)
		return !row.settlements.length && row.admission !== "APPROVED";
	const q = old.portfolio.positionQuantity,
		o = row.order,
		[s] = row.settlements;
	if (
		!sold ||
		q <= 0 ||
		next.portfolio.positionQuantity !== 0 ||
		row.admission !== "APPROVED" ||
		o?.type !== "MARKET" ||
		o.side !== "SELL" ||
		o.quantity !== q ||
		row.settlements.length !== 1 ||
		!s ||
		s.clientOrderId !== o.clientOrderId ||
		s.outcome !== "FILLED" ||
		s.quantity !== q ||
		s.price === null ||
		s.fee === null ||
		s.parentClose !== next.closeAt ||
		s.executedAt !== next.closeAt + 1 ||
		s.executedAt !== next.lastTradeAt
	)
		return false;
	const gross = q * s.price,
		fee = gross * 0.0006;
	return (
		near(s.fee, fee) &&
		near(next.fees, old.fees + fee) &&
		near(next.portfolio.cash, old.portfolio.cash + gross - fee) &&
		near(
			next.realizedPnl,
			old.realizedPnl + (s.price - old.portfolio.averagePrice) * q - fee,
		)
	);
}
export function autonomousPublication(
	previous: Book | null,
	current: Book | null,
	step: AutonomousStep,
): Book {
	const b = step.book;
	validate(b);
	check(
		b.revision === (previous?.revision ?? 0) + 1 &&
			step.decisions.length === products.length,
		"INVALID_STEP",
	);
	if (!previous || !current) {
		check(!previous && !current, "INVALID_STEP");
		return b;
	}
	check(
		b.closeAt === previous.closeAt + intervalMs &&
			previous.revision === current.revision,
		"INVALID_STEP",
	);
	const late = previous !== current && !same(previous, current);
	const pockets = { ...current.pockets },
		equity = { ...current.equity },
		held = { ...current.exposure };
	for (const [index, id] of products.entries()) {
		const prior = previous.pockets[id]!,
			p = current.pockets[id]!,
			candidate = b.pockets[id]!,
			r = candidate.protection;
		if (prior.protection && r && prior.enteredAt === candidate.enteredAt)
			check(r.stopLossPrice >= prior.protection.stopLossPrice, "CONFLICT");
		if (!late) continue;
		const sold = p.lastTradeAt !== null && p.lastTradeAt >= b.closeAt;
		check(
			compatible(prior, candidate, step.decisions[index]!, sold),
			"CONFLICT",
		);
		// The old stop remains in force. Only the market context moves forward;
		// recompute valuation and exposure at that mark, never at the fill price.
		equity[id] =
			p.portfolio.cash +
			p.portfolio.positionQuantity * candidate.previousMark.price;
		const risk = resolveDailyRiskWindow(
			p.dailyRiskWindow,
			b.closeAt,
			equity[id],
		);
		pockets[id] = {
			...p,
			revision: b.revision,
			closeAt: b.closeAt,
			previousIndicators: candidate.previousIndicators,
			previousMark: candidate.previousMark,
			dailyRiskWindow: risk.window,
			lastDailyPnl: risk.dailyPnl,
		};
		held[id] = exposure(pockets[id]);
	}
	if (!late) return b;
	const merged = {
		...current,
		revision: b.revision,
		closeAt: b.closeAt,
		candles: b.candles,
		pockets,
		equity,
		exposure: held,
	};
	validate(merged);
	return merged;
}
