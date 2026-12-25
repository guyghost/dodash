import { createOrderIntent } from "@dodash/domain";
import {
	initialStopDepthSettlement,
	resolveDailyRiskWindow,
	resolveStopDepthSettlement,
	STOP_SETTLEMENT_HASH,
	type StopDepthFill,
	type StopDepthSettlementEvent,
	type StopDepthSettlementState,
} from "@dodash/models";
import { executePaperOrder } from "@dodash/paper-execution";
import type { PaperAbcBook } from "./abc-book.types.js";
import type { PaperAbcProductState } from "./replay.js";

async function parent(raw: string): Promise<PaperAbcBook> {
	if (typeof raw !== "string" || raw.length > 1048576)
		throw Error("INVALID_SOURCE");
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(raw),
	);
	const digest = Array.from(new Uint8Array(bytes), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
	if (digest !== STOP_SETTLEMENT_HASH[15]) throw Error("INVALID_SOURCE");
	return JSON.parse(raw).book;
}

// Compare JSON structure without coercion (e.g. undefined/missing, null/NaN)
// or a dependency on node:util. Compare against a trusted plain JSON value.
export function sameDepthValue(actual: unknown, expected: unknown): boolean {
	if (Object.is(actual, expected)) return true;
	if (
		!actual ||
		!expected ||
		typeof actual !== "object" ||
		typeof expected !== "object" ||
		Array.isArray(actual) !== Array.isArray(expected)
	)
		return false;
	if (
		!Array.isArray(actual) &&
		(Object.prototype.toString.call(actual) !== "[object Object]" ||
			Object.prototype.toString.call(expected) !== "[object Object]")
	)
		return false;
	const keys = Reflect.ownKeys(expected);
	return (
		Reflect.ownKeys(actual).length === keys.length &&
		keys.every(
			(key) =>
				Object.hasOwn(actual, key) &&
				sameDepthValue(Reflect.get(actual, key), Reflect.get(expected, key)),
		)
	);
}

function sell(p: PaperAbcProductState, price: number, executedAt: number) {
	const { productId, enteredAt } = p,
		quantity = p.portfolio.positionQuantity;
	if (
		p.protection?.side !== "LONG" ||
		enteredAt === null ||
		p.pending !== null ||
		quantity <= 0
	)
		throw Error("INVALID_SETTLEMENT");
	const key = `P21T-${productId}-${enteredAt}`;
	const intent = createOrderIntent({
		clientOrderId: key,
		decisionId: key,
		productId,
		strategyIds: ["P21T-STOP"],
		type: "MARKET",
		side: "SELL",
		quantity,
		limitPrice: null,
	});
	if (!intent.ok) throw Error("INVALID_SETTLEMENT");
	// The VWAP already accounts for depth. The entry fee is in averagePrice.
	const result = executePaperOrder(
		p.portfolio,
		intent.value,
		price,
		executedAt,
		{ feeBps: 6, slippageBps: 0 },
	);
	if (!result.ok) throw Error("INVALID_SETTLEMENT");
	const { portfolio, trade } = result.value;
	const risk = resolveDailyRiskWindow(
		p.dailyRiskWindow,
		executedAt,
		portfolio.cash,
	);
	if (
		trade.closedQuantity !== quantity ||
		portfolio.positionQuantity !== 0 ||
		portfolio.averagePrice !== 0 ||
		risk.window !== p.dailyRiskWindow
	)
		throw Error("INVALID_SETTLEMENT");
	const pocket: PaperAbcProductState = {
		...p,
		portfolio,
		realizedPnl: p.realizedPnl + trade.realizedPnl,
		fees: p.fees + trade.fill.fee,
		lastTradeAt: trade.fill.executedAt,
		lastDailyPnl: risk.dailyPnl,
		enteredAt: null,
		protection: null,
	};
	return { pocket, fill: trade.fill };
}

// Only the observation prefix is input. Never trust a supplied SETTLED event,
// even in a journal that would otherwise be valid or ended in a terminal state.
export async function settleDepthEvents(
	raw15: string,
	events: readonly StopDepthSettlementEvent[],
) {
	// The pinned parent has exactly two longs and at most 60 slots each.
	if (!Array.isArray(events) || events.length < 2 || events.length > 2 + 2 * 60)
		throw Error("INVALID_SEQUENCE");
	let journal: readonly StopDepthSettlementEvent[];
	try {
		journal = structuredClone(events);
	} catch {
		throw Error("INVALID_JOURNAL");
	}
	const source = await parent(raw15);
	const publication = journal[0];
	if (
		publication?.type !== "PUBLISH" ||
		publication.hash !== STOP_SETTLEMENT_HASH[15] ||
		!sameDepthValue(publication.book, source)
	)
		throw Error("INVALID_SOURCE");
	let pricing = initialStopDepthSettlement();
	for (const [i, event] of journal.entries()) {
		if (!event) throw Error("INVALID_SEQUENCE");
		const last = i === journal.length - 1;
		if (
			last
				? event.type !== "SEAL"
				: i !== 0 && event.type !== "BOOK" && event.type !== "MISS"
		)
			throw Error("INVALID_SEQUENCE");
		pricing = resolveStopDepthSettlement(pricing, event);
		if (pricing.status !== (last ? "pricing" : "watching"))
			throw Error(pricing.code);
	}
	const pockets = { ...source.pockets },
		equity = { ...source.equity },
		exposure = { ...source.exposure };
	const fills = pricing.exits.map((exit): StopDepthFill => {
		const { productId, enteredAt } = exit;
		const p = pockets[productId];
		if (
			!p ||
			p.productId !== productId ||
			exit.side !== "LONG" ||
			enteredAt !== p.enteredAt ||
			exit.quantity !== p.portfolio.positionQuantity ||
			exit.stop !== p.protection?.stopLossPrice
		)
			throw Error("INVALID_SETTLEMENT");
		const { pocket, fill } = sell(p, exit.vwap, exit.receivedAt);
		pockets[productId] = pocket;
		equity[productId] = pocket.portfolio.cash;
		exposure[productId] = 0;
		return {
			productId,
			side: "SELL",
			quantity: fill.quantity,
			price: fill.price,
			fee: fill.fee,
			lastTradeAt: fill.executedAt,
			cash: pocket.portfolio.cash,
			realizedPnl: pocket.realizedPnl,
			fees: pocket.fees,
			lastDailyPnl: pocket.lastDailyPnl,
			equity: pocket.portfolio.cash,
		};
	});
	const event: Extract<StopDepthSettlementEvent, { type: "SETTLED" }> = {
		type: "SETTLED",
		fills,
	};
	const state: StopDepthSettlementState = resolveStopDepthSettlement(
		pricing,
		event,
	);
	if (state.status !== "ready" && state.status !== "halted")
		throw Error("INVALID_SETTLEMENT");
	const book: PaperAbcBook = { ...source, pockets, equity, exposure };
	return { event, book, state };
}
