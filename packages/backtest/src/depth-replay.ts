import { type Candle, validateMarketDataIntegrity } from "@dodash/domain";
import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	ABC_PROTOCOL,
	resolveStopDepthSettlement,
	STOP_SETTLEMENT_HASH,
	type StopDepthSettlementEvent,
} from "@dodash/models";
import type { PaperAbcBook, PaperAbcStep } from "./abc-book.types.js";
import { indicators as config } from "./abc-indicators.js";
import {
	sameDepthValue as same,
	settleDepthEvents,
} from "./depth-settlement.js";

const { products, intervalMs, arms } = ABC_PROTOCOL;
export type DepthStepProof = Readonly<{
	raw15: string;
	events: readonly StopDepthSettlementEvent[];
}>;

// P2.1t: authenticate the untouched parent and replay the entire slot journal.
// Neither the caller's balances nor any field of its SETTLED proposal is reused.
export async function rebuildDepthStep(
	input: PaperAbcStep,
	proof: DepthStepProof,
) {
	const { previous, arm, closedBatch, indicators } = structuredClone(input);
	const evidence = structuredClone(proof);
	const { raw15, events } = evidence;
	if (
		arm !== "C" ||
		previous?.arm !== "C" ||
		previous.revision !== 15 ||
		previous.configHash !== arms.C.configHash ||
		Object.keys(evidence).length !== 2 ||
		!Array.isArray(events) ||
		events.at(-1)?.type !== "SETTLED" ||
		events[0]?.type !== "PUBLISH" ||
		events[0].hash !== STOP_SETTLEMENT_HASH[15] ||
		!same(events[0].book, previous) ||
		!same(evidence, JSON.parse(JSON.stringify(evidence)))
	)
		return null;
	// settleDepthEvents hashes raw15 against STOP_SETTLEMENT_HASH[15] and matches
	// every field of PUBLISH.book before pricing a single contact.
	const { event, state, book } = await settleDepthEvents(
		raw15,
		events.slice(0, -1),
	);
	if (
		!same(events.at(-1), event) ||
		state.status !== "ready" ||
		state.trialId !== events[0].trialId ||
		state.hash !== STOP_SETTLEMENT_HASH[15] ||
		state.revision !== previous.revision ||
		state.closeAt !== previous.closeAt ||
		!same(state.fills, event.fills) ||
		state.exits.length !== event.fills.length ||
		resolveStopDepthSettlement(state, { type: "ADVANCE" }).status !==
			"advancing" ||
		!event.fills.length
	)
		return null;
	const sold = new Set<string>();
	for (const fill of event.fills) {
		const id = fill.productId,
			p = book.pockets[id],
			prior = previous.pockets[id],
			exit = state.exits.find((e) => e.productId === id);
		if (
			!p ||
			!prior ||
			sold.has(id) ||
			p.productId !== id ||
			p.revision !== 15 ||
			p.closeAt !== previous.closeAt ||
			prior.portfolio.positionQuantity !== fill.quantity ||
			!exit ||
			prior.enteredAt !== exit.enteredAt ||
			exit.vwap !== fill.price ||
			p.lastTradeAt !== exit.receivedAt ||
			p.lastTradeAt === null ||
			p.lastTradeAt < p.closeAt ||
			p.lastTradeAt >= p.closeAt + intervalMs ||
			p.portfolio.positionQuantity !== 0 ||
			p.portfolio.averagePrice !== 0 ||
			p.protection !== null ||
			p.pending !== null ||
			p.enteredAt !== null ||
			book.exposure[id] !== 0
		)
			return null;
		sold.add(id);
	}
	return verifySaleWindows(
		{ arm, previous, closedBatch, indicators },
		book,
		sold,
	);
}

export async function verifySaleWindows(
	{ arm, previous, closedBatch, indicators }: PaperAbcStep,
	book: PaperAbcBook,
	sold: ReadonlySet<string>,
) {
	if (!previous || !sold.size) return null;
	// The next candle cannot affect pricing. Recalculate all four snapshots after
	// settlement, even for unsold products contributing to the portfolio gate.
	if (
		Object.keys(closedBatch).length !== products.length ||
		Object.keys(indicators).length !== products.length
	)
		return null;
	const windows = new Map<
		string,
		{ candles: readonly Candle[]; snapshot: IndicatorSnapshot }
	>();
	for (const id of products) {
		const bars = closedBatch[id],
			bar = bars?.[0];
		if (
			!Array.isArray(bars) ||
			bars.length !== 1 ||
			!bar ||
			Object.keys(bar).length !== 6 ||
			bar.start !== book.closeAt ||
			!same(book.candles[id], previous.candles[id])
		)
			return null;
		const candles = [...book.candles[id]!.slice(1), bar];
		if (!validateMarketDataIntegrity(candles, intervalMs, null).ok) return null;
		const result = await computeIndicators(candles, config);
		if (!result.ok || !same([result.value], indicators[id])) return null;
		if (sold.has(id)) windows.set(id, { candles, snapshot: result.value });
	}
	if (windows.size !== sold.size) return null;
	return { input: { arm, previous: book, closedBatch, indicators }, windows };
}
