import { ABC_PROTOCOL } from "./paper-abc-holdout.js";
import { validCandle } from "./paper-abc-market-grid.js";
import type { ParityRow } from "./paper-replay-parity.types.js";
import { near } from "./paper-stop-depth-settlement.book.js";
import type { StopDepthPocket } from "./paper-stop-depth-settlement.types.js";
import type {
	StopMarketRelayBook as Book,
	StopMarketRelayState as State,
	StopMarketRelayStep as Step,
} from "./paper-stop-market-relay.types.js";
import { readMarketPockets } from "./paper-stop-market-window.book.js";

const { products, intervalMs, warmup } = ABC_PROTOCOL;
export const relayClose = Date.UTC(2026, 11, 26, 12);
export function sameJson(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (
		!a ||
		!b ||
		typeof a !== "object" ||
		typeof b !== "object" ||
		Array.isArray(a) !== Array.isArray(b)
	)
		return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(k) =>
				Object.hasOwn(b, k) && sameJson(Reflect.get(a, k), Reflect.get(b, k)),
		)
	);
}
function freezeJson<T>(value: T): T {
	if (value && typeof value === "object") {
		for (const child of Object.values(value)) freezeJson(child);
		Object.freeze(value);
	}
	return value;
}
export function snapshot<T>(value: T): T | null {
	try {
		const copy = JSON.parse(JSON.stringify(value));
		return sameJson(copy, value) ? freezeJson(copy) : null;
	} catch {
		return null;
	}
}
function rowMatches(row: ParityRow, p: StopDepthPocket, b: Book) {
	const { productId: id, portfolio } = p;
	return (
		row?.productId === id &&
		row.closeAt === b.closeAt &&
		row.cash === portfolio.cash &&
		row.averagePrice === portfolio.averagePrice &&
		row.positionQuantity === portfolio.positionQuantity &&
		row.realizedPnl === p.realizedPnl &&
		row.equity === b.equity[id] &&
		row.dailyPnl === p.lastDailyPnl &&
		row.lastTradeAt === p.lastTradeAt &&
		sameJson(row.protection, p.protection) &&
		Array.isArray(row.settlements) &&
		Number.isFinite(row.reservation) &&
		near(
			b.exposure[id]!,
			Math.abs(portfolio.positionQuantity) * p.previousMark.price +
				row.reservation,
		) &&
		["APPROVED", "REJECTED", "NO_ACTION"].includes(row.admission)
	);
}
export function relayStep(step: Step, prior: Book | null) {
	const revision = prior ? prior.revision + 1 : 12,
		closeAt = relayClose + (revision - 12) * intervalMs,
		b = step?.book;
	const parsed = readMarketPockets(
		b,
		closeAt,
		closeAt + (prior ? 60000 : 73205),
		revision,
	);
	if (
		!parsed ||
		Object.keys(step).length !== 4 ||
		!b.candles ||
		Object.keys(b.candles).length !== 4 ||
		!Array.isArray(step.decisions) ||
		step.decisions.length !== 4 ||
		!Array.isArray(step.operations) ||
		!Array.isArray(step.omissions)
	)
		return null;
	const ops: unknown[] = [];
	for (const [i, id] of products.entries()) {
		const p = b.pockets[id]!,
			row = step.decisions[i] as ParityRow,
			history = b.candles[id];
		if (
			!rowMatches(row, p, b) ||
			!Array.isArray(history) ||
			history.length !== warmup ||
			history.at(-1)?.close !== p.previousMark.price ||
			!history.every((c, j) =>
				validCandle(c, closeAt - (warmup - j) * intervalMs),
			) ||
			!p.previousIndicators ||
			typeof p.previousIndicators !== "object"
		)
			return null;
		const seed = Reflect.get(p.previousIndicators, "candleClosedAt");
		if (seed !== closeAt - intervalMs && seed !== closeAt - 2 * intervalMs)
			return null;
		if (
			prior &&
			(!sameJson(history.slice(0, -1), prior.candles[id]!.slice(1)) ||
				!sameJson(p.dailyRiskWindow, prior.pockets[id]!.dailyRiskWindow))
		)
			return null;
		for (const settlement of row.settlements) {
			if (!settlement?.clientOrderId) return null;
			ops.push({
				product: id,
				id: `settle:${settlement.clientOrderId}`,
				kind: "SETTLEMENT",
				settlement,
			});
		}
		if (row.admission === "APPROVED") {
			if (!row.order?.clientOrderId) return null;
			ops.push({
				product: id,
				id: `order:${row.order.clientOrderId}`,
				kind: "ADMISSION",
				order: row.order,
			});
		}
	}
	return sameJson(ops, step.operations) ? parsed : null;
}
function unchanged(p: StopDepthPocket, old: StopDepthPocket) {
	return (
		sameJson(p.portfolio, old.portfolio) &&
		p.lastTradeAt === old.lastTradeAt &&
		p.enteredAt === old.enteredAt &&
		p.realizedPnl === old.realizedPnl &&
		p.fees === old.fees &&
		(!old.protection ||
			(!!p.protection &&
				p.protection.stopLossPrice >= old.protection.stopLossPrice))
	);
}
function closed(p: StopDepthPocket, old: StopDepthPocket, row: ParityRow) {
	const [sale] = row.settlements,
		q = old.portfolio.positionQuantity,
		order = row.order;
	if (
		q <= 0 ||
		p.portfolio.positionQuantity !== 0 ||
		row.admission !== "APPROVED" ||
		order?.type !== "MARKET" ||
		order.side !== "SELL" ||
		order.quantity !== q ||
		row.settlements.length !== 1 ||
		!sale ||
		sale.clientOrderId !== order.clientOrderId ||
		sale.parentClose !== p.closeAt ||
		sale.outcome !== "FILLED" ||
		sale.quantity !== q ||
		sale.protection !== null ||
		sale.executedAt !== p.closeAt + 1 ||
		sale.executedAt !== p.lastTradeAt ||
		sale.price === null ||
		!(sale.price > 0) ||
		sale.fee === null
	)
		return false;
	const n = q * sale.price,
		f = n * 0.0006;
	return (
		near(sale.fee, f) &&
		near(p.fees, old.fees + f) &&
		near(p.portfolio.cash, old.portfolio.cash + n - f) &&
		near(
			p.realizedPnl,
			old.realizedPnl + (sale.price - old.portfolio.averagePrice) * q - f,
		)
	);
}
export function lateSale(s: State) {
	return s.fill !== null && s.fill.lastTradeAt >= s.closeAt + intervalMs;
}
// La génération financière n'est jamais réutilisée après une vente. Seul le contexte marché passe.
export function publication(s: State): Book | null {
	if (s.status !== "ready" || !s.book || !s.candidate) return null;
	const late = lateSale(s),
		step = s.candidate,
		b = step.book;
	const parent =
		!late && s.settledBook?.revision === s.revision ? s.settledBook : s.book;
	if (step.omissions.length) return null;
	for (const [i, id] of products.entries()) {
		const old = parent.pockets[id]!,
			p = b.pockets[id]!,
			row = step.decisions[i] as ParityRow;
		if (p.pending) {
			const o = row.order;
			if (
				late ||
				b.revision !== 14 ||
				p.portfolio.positionQuantity !== 0 ||
				row.admission !== "APPROVED" ||
				o?.type !== "LIMIT" ||
				o.side !== p.pending.side ||
				o.quantity !== p.pending.quantity ||
				o.limitPrice !== p.pending.limitPrice ||
				Reflect.get(p.pending, "clientOrderId") !== o.clientOrderId
			)
				return null;
		}
		if (unchanged(p, old)) {
			if (
				row.settlements.length ||
				(!p.pending && row.admission === "APPROVED")
			)
				return null;
		} else if (!closed(p, old, row)) return null;
	}
	if (!late) return b;
	const sold = s.settledBook;
	if (!sold) return null;
	const pockets = { ...sold.pockets };
	for (const id of products) {
		const p = b.pockets[id]!;
		pockets[id] = Object.freeze({
			...sold.pockets[id]!,
			revision: b.revision,
			closeAt: b.closeAt,
			previousIndicators: p.previousIndicators,
			previousMark: p.previousMark,
		});
	}
	return Object.freeze({
		...sold,
		revision: b.revision,
		closeAt: b.closeAt,
		candles: b.candles,
		pockets: Object.freeze(pockets),
	});
}
