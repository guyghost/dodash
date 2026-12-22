import type { ParitySettlement } from "./paper-replay-parity.types.js";
import type { PaperStopCloudState } from "./paper-stop-cloud.types.js";
import { STOP_DELIVERY } from "./paper-stop-delivery.js";

type Closed = PaperStopCloudState["closed"][number];
type Leg = Pick<
	ParitySettlement,
	"clientOrderId" | "outcome" | "executedAt" | "price" | "quantity" | "fee"
>;
export type PaperStopFeedEvidence = Readonly<{
	entry: Leg;
	exit: Leg;
	publishedAt: number;
	closed: Closed;
}>;
const { count, firstClose, intervalMs, publicationDelayMs } = STOP_DELIVERY;
const entryClose = firstClose + (count - 2) * intervalMs;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const counter = (n: number) => Number.isSafeInteger(n) && n >= 0;
function filled(
	leg: Leg,
	quantity: number,
	close: number,
): leg is Leg & { price: number; fee: number; executedAt: number } {
	return (
		leg?.outcome === "FILLED" &&
		typeof leg.clientOrderId === "string" &&
		!!leg.clientOrderId.trim() &&
		leg.quantity === quantity &&
		leg.price !== null &&
		positive(leg.price) &&
		leg.fee !== null &&
		Number.isFinite(leg.fee) &&
		leg.fee >= 0 &&
		(leg.executedAt === close || leg.executedAt === close + 1)
	);
}

// The cloud relay records until the next publication, not just until C settles.
// A late quote remains an observation, never a counterfactual execution.
function measure(
	input: PaperStopFeedEvidence,
	track: Closed["fast"],
	cadence: number,
	exitedAt: number,
) {
	const {
		publishedAt,
		closed: {
			position: { quantity, side, stop },
		},
	} = input;
	const { samples, misses, contact: c } = track;
	const direction = side === "LONG" ? 1 : -1;
	if (
		!counter(samples) ||
		!counter(misses) ||
		track.nextAt !== null ||
		samples + misses > intervalMs / cadence
	)
		return null;
	if (c) {
		const top = side === "LONG" ? c.bid : c.ask;
		if (
			!samples ||
			c.quantity !== quantity ||
			c.revision !== count - 1 ||
			c.stop !== stop ||
			c.misses !== misses ||
			!positive(c.bid) ||
			!positive(c.ask) ||
			c.ask <= c.bid ||
			direction * (stop - top) < 0 ||
			!counter(c.requestAt) ||
			c.requestAt < publishedAt ||
			c.requestAt % cadence !== 0 ||
			!counter(c.bookAt) ||
			c.bookAt < publishedAt ||
			!counter(c.receivedAt) ||
			c.receivedAt >= publishedAt + intervalMs ||
			c.ageMs !== c.receivedAt - c.bookAt ||
			!counter(c.ageMs) ||
			c.ageMs > 2000 ||
			c.roundTripMs !== c.receivedAt - c.requestAt ||
			!counter(c.roundTripMs) ||
			c.roundTripMs > 2000
		)
			return null;
		if (c.vwap === null) {
			if (c.slippageBps !== null) return null;
		} else if (
			!positive(c.vwap) ||
			direction * (c.vwap - top) > top * 8 * Number.EPSILON ||
			c.slippageBps === null ||
			!Number.isFinite(c.slippageBps) ||
			Math.abs(c.slippageBps - ((direction * (stop - c.vwap)) / stop) * 10000) >
				1e-8
		)
			return null;
	}
	const expected = c
		? (c.requestAt - publishedAt) / cadence + 1
		: intervalMs / cadence;
	const category =
		misses || samples !== expected
			? "INCOMPLETE"
			: !c
				? "NO_CONTACT"
				: c.receivedAt >= exitedAt
					? "AT_OR_AFTER_EXIT"
					: c.vwap === null
						? "INSUFFICIENT_DEPTH"
						: "PRICED";
	const price = category === "PRICED" ? c!.vwap : null;
	const top = c && (side === "LONG" ? c.bid : c.ask);
	const depth = price === null ? null : direction * (top! - price);
	const adverse = price === null ? null : direction * (stop - price);
	return {
		category,
		samples,
		misses,
		contact: c && { ...c },
		elapsedMs: c ? c.receivedAt - publishedAt : null,
		depthCost: depth === null ? null : depth * quantity,
		depthCostBps: depth === null ? null : (depth / top!) * 10000,
		stopGap: adverse === null ? null : adverse * quantity,
		slippageBps: adverse === null ? null : (adverse / stop) * 10000,
		fee: price === null ? null : price * quantity * 0.0006,
	} as const;
}

/** P2.0t accounting and P2.0u paired denominator on the P2.1b calendar. */
export function resolvePaperStopFeedMetrics(input: PaperStopFeedEvidence) {
	const { entry, exit, publishedAt, closed } = input;
	const { quantity, side, enteredAt, stop } = closed.position;
	if (
		!positive(quantity) ||
		!positive(stop) ||
		(side !== "LONG" && side !== "SHORT") ||
		publishedAt !== entryClose + publicationDelayMs ||
		!filled(entry, quantity, entryClose) ||
		!filled(exit, quantity, entryClose + intervalMs) ||
		enteredAt !== entry.executedAt ||
		entry.clientOrderId === exit.clientOrderId
	)
		return { ok: false, code: "INVALID_SETTLEMENT" } as const;
	const fast = measure(input, closed.fast, 5000, exit.executedAt),
		slow = measure(input, closed.slow, 15000, exit.executedAt);
	if (!fast || !slow) return { ok: false, code: "INVALID_CONTACT" } as const;
	const signed = side === "LONG" ? quantity : -quantity;
	const paperNet = signed * (exit.price - entry.price) - entry.fee - exit.fee;
	const paired = fast.category === "PRICED" && slow.category === "PRICED";
	const delta = (track: typeof fast) =>
		paired
			? signed * (track.contact!.vwap! - exit.price) + exit.fee - track.fee!
			: null;
	const fastDelta = delta(fast),
		slowDelta = delta(slow);
	const difference = paired ? fastDelta! - slowDelta! : null;
	const contactGapMs =
		fast.contact && slow.contact
			? slow.contact.receivedAt - fast.contact.receivedAt
			: null;
	const amounts = [
		paperNet,
		fastDelta,
		slowDelta,
		difference,
		...[fast, slow].flatMap((t) => [
			t.depthCost,
			t.depthCostBps,
			t.stopGap,
			t.slippageBps,
			t.fee,
		]),
	];
	if (
		amounts.some((n) => n !== null && !Number.isFinite(n)) ||
		!positive(quantity * entry.price) ||
		!positive(quantity * exit.price)
	)
		return { ok: false, code: "NUMERIC_RANGE" } as const;
	return {
		ok: true,
		scope: "SYNTHETIC_ONLY",
		productId: "SOL-USD",
		quantity,
		side,
		stop,
		publishedAt,
		enteredAt,
		entryId: entry.clientOrderId,
		entryPrice: entry.price,
		entryFee: entry.fee,
		exitedAt: exit.executedAt,
		exitId: exit.clientOrderId,
		exitPrice: exit.price,
		exitFee: exit.fee,
		paperNet,
		fast: { ...fast, netDelta: fastDelta },
		slow: { ...slow, netDelta: slowDelta },
		paired: {
			count: Number(paired),
			paperNet: paired ? paperNet : null,
			fastDelta,
			slowDelta,
			difference,
			contactGapMs,
		},
	} as const;
}
