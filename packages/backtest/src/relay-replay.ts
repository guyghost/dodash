import type { Candle } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	type StopMarketRelayEvent as Event,
	initialStopMarketRelay,
	marketRelayPublication,
	resolveStopMarketRelay,
	type StopMarketRelayStep,
} from "@dodash/models";
import type { PaperAbcBook, PaperAbcStep } from "./abc-book.types.js";
import { indicators as config } from "./abc-indicators.js";
import { marketRelayFill, sameDepthValue as same } from "./depth-settlement.js";

const { products, intervalMs } = ABC_PROTOCOL;
export type MarketRelayProof = Readonly<{ events: readonly Event[] }>;

// The synthetic adapter admits exactly one canonical print per candle. Bind
// both the overlap and the new bar, even if an attacker recomputes indicators.
function wire(id: string, c: Candle) {
	return {
		t: c.start,
		T: c.start + intervalMs - 1,
		s: id.slice(0, -4),
		i: "5m",
		o: String(c.open),
		h: String(c.high),
		l: String(c.low),
		c: String(c.close),
		v: String(c.volume),
		n: 1,
	};
}
function connector(previous: PaperAbcBook, next: PaperAbcStep["closedBatch"]) {
	return products.map((id) => [
		wire(id, previous.candles[id]!.at(-1)!),
		wire(id, next[id]!.at(-1)!),
	]);
}

// A valid exceptional step 14 implies the step-13 candidate was ordinary:
// an earlier pre-close sale would have exhausted the exception at step 13.
// Rebuild only this one candidate, never the 1→12 source prefix.
export async function relayPriorInput(
	previous: PaperAbcBook,
	result: StopMarketRelayStep,
) {
	const candles = (result.book as PaperAbcBook).candles;
	const indicators: Record<string, IndicatorSnapshot[]> = {},
		closedBatch: Record<string, Candle[]> = {};
	for (const id of products) {
		const history = candles[id]!;
		const computed = await computeIndicators(history, config);
		if (!computed.ok) throw Error("INVALID_STEP");
		indicators[id] = [computed.value];
		closedBatch[id] = [history.at(-1)!];
	}
	return { arm: "C" as const, previous, closedBatch, indicators };
}

export async function verifyRelayProof(
	request: PaperAbcStep,
	proof: MarketRelayProof,
	digest: (text: string) => Promise<string>,
) {
	const { previous, arm, closedBatch } = request,
		{ events } = proof;
	if (
		arm !== "C" ||
		previous?.arm !== "C" ||
		![12, 13].includes(previous.revision) ||
		Object.keys(proof).length !== 1 ||
		!Array.isArray(events) ||
		events.length > 263 ||
		events[0]?.type !== "START" ||
		events.at(-1)?.type !== "BEGIN" ||
		!same(proof, JSON.parse(JSON.stringify(proof)))
	)
		return null;
	let state = initialStopMarketRelay();
	const start = events[0].step;
	let prior: StopMarketRelayStep | null = null;
	for (const event of events) {
		switch (event.type) {
			case "START":
			case "RESULT":
				if (
					Object.keys(event.step).length !== 4 ||
					event.hash !== (await digest(JSON.stringify(event.step)))
				)
					return null;
				if (event.type === "RESULT") {
					if (prior || !state.book || event.step.book.revision !== 13)
						return null;
					const pairs = connector(
						state.book as PaperAbcBook,
						(event.step.book as PaperAbcBook).candles,
					);
					if (
						event.token.connectorHash !== (await digest(JSON.stringify(pairs)))
					)
						return null;
					prior = event.step;
				}
				break;
			case "PUBLISH": {
				const expected = marketRelayPublication(state);
				if (
					!expected ||
					!same(event.book, expected) ||
					event.hash !== (await digest(JSON.stringify(event.book)))
				)
					return null;
				break;
			}
			case "BOOK": {
				const { fill, ...quote } = event;
				if (!same(fill, marketRelayFill(state, quote))) return null;
				break;
			}
			case "RESERVE":
			case "BEGIN":
				break;
			default:
				return null;
		}
		state = resolveStopMarketRelay(state, event);
		if (state.status === "failed" || state.status === "halted") return null;
	}
	const { fill, settledBook, token } = state;
	if (
		state.status !== "computing" ||
		!token ||
		!fill ||
		!settledBook ||
		!state.book ||
		!same(previous, state.book) ||
		token.revision !== previous.revision + 1 ||
		token.parentHash !== state.hash ||
		token.generation !== state.generation ||
		token.connectorHash !==
			(await digest(JSON.stringify(connector(previous, closedBatch)))) ||
		fill.lastTradeAt <= previous.closeAt + 1 ||
		fill.lastTradeAt >= previous.closeAt + intervalMs
	)
		return null;
	const carried = settledBook.revision !== previous.revision;
	if (carried && (settledBook.revision !== 12 || previous.revision !== 13))
		return null;
	const book = (carried ? state.book : settledBook) as PaperAbcBook;
	const pocket = book.pockets[fill.productId]!;
	if (
		pocket.lastTradeAt !== fill.lastTradeAt ||
		pocket.fees !== fill.fees ||
		pocket.realizedPnl !== fill.realizedPnl ||
		pocket.lastDailyPnl !== fill.lastDailyPnl ||
		pocket.portfolio.cash !== fill.cash ||
		pocket.portfolio.positionQuantity !== 0 ||
		pocket.portfolio.averagePrice !== 0 ||
		pocket.protection !== null ||
		pocket.enteredAt !== null ||
		pocket.pending !== null ||
		book.exposure[fill.productId] !== 0 ||
		book.equity[fill.productId] !== fill.equity
	)
		return null;
	return { book, id: fill.productId, start, prior };
}
