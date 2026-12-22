import type { ParitySettlement } from "./paper-replay-parity.types.js";
import type {
	PaperStopContinuityPosition,
	PaperStopContinuityTrack as Track,
} from "./paper-stop-continuity.types.js";
import { STOP_DAY as grid } from "./paper-stop-day.js";
import { STOP_HANDOFF_DELAY_MS } from "./paper-stop-handoff.js";

type DispatchDelay = 0 | typeof STOP_HANDOFF_DELAY_MS;

/** Only fully settled round trips. Open exposure and reservations remain in the book. */
export type PaperStopDayTrade = Readonly<{
	productId: string;
	position: PaperStopContinuityPosition;
	entry: ParitySettlement;
	exit: ParitySettlement;
	fast: Track;
	slow: Track;
}>;
const categories = () => ({
	INCOMPLETE: 0,
	NO_CONTACT: 0,
	INSUFFICIENT_DEPTH: 0,
	AT_OR_AFTER_EXIT: 0,
	PRICED: 0,
});
type Category = keyof ReturnType<typeof categories>;
type Issue =
	"INVALID_SETTLEMENT" | "INVALID_TRACK" | "DUPLICATE" | "NUMERIC_RANGE";
const reject = (code: Issue) => ({ ok: false, code }) as const;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const close = (t: number) => t - (t % grid.intervalMs);
const publication = (execution: number) =>
	close(execution) + grid.publicationDelayMs;
const tolerance = 1e-8;

type Fill = ParitySettlement & {
	price: number;
	fee: number;
	executedAt: number;
};
function filled(s: ParitySettlement, q: number): s is Fill {
	if (s?.outcome !== "FILLED" || s.executedAt === null || !count(s.executedAt))
		return false;
	const at = close(s.executedAt);
	return (
		typeof s.clientOrderId === "string" &&
		!!s.clientOrderId.trim() &&
		s.quantity === q &&
		s.price !== null &&
		positive(s.price) &&
		s.fee !== null &&
		Number.isFinite(s.fee) &&
		s.fee >= 0 &&
		at >= grid.firstClose &&
		at <= grid.endAt &&
		s.executedAt - at <= 1 &&
		(s.parentClose === at || s.parentClose === at - grid.intervalMs)
	);
}

// A revision owns slots up to the following publication, not just to its candle close.
function classify(
	track: Track,
	position: PaperStopContinuityPosition,
	exit: Fill,
	cadence: number,
	delay: DispatchDelay,
): Category | null {
	if (
		!track ||
		!count(track.samples) ||
		!count(track.misses) ||
		track.nextAt !== null
	)
		return null;
	const { samples, misses, contact: c } = track;
	// New positions never inherit a nominal slot that predates their publication.
	const first = Math.ceil(publication(position.enteredAt) / cadence) * cadence;
	const end = Math.min(publication(exit.executedAt), grid.endAt);
	// A passive fill and immediate market exit can share a close: no L2 window.
	const expected = c
		? (c.requestAt - first) / cadence + 1
		: Math.max(0, Math.ceil((end - delay - first) / cadence));
	// P2.1f accounts for every eligible dispatch, including explicit misses.
	if (
		samples + misses > expected ||
		(delay !== 0 && samples + misses !== expected)
	)
		return null;
	if (c === null)
		return misses || samples !== expected ? "INCOMPLETE" : "NO_CONTACT";
	if (
		!c ||
		!samples ||
		c.quantity !== position.quantity ||
		c.misses !== misses ||
		!positive(c.stop) ||
		!positive(c.bid) ||
		!positive(c.ask) ||
		c.ask <= c.bid ||
		!count(c.requestAt) ||
		c.requestAt < first ||
		c.requestAt % cadence !== 0 ||
		!count(c.bookAt) ||
		!count(c.receivedAt) ||
		c.receivedAt >= end ||
		c.receivedAt < c.requestAt + delay ||
		!count(c.ageMs) ||
		c.ageMs !== c.receivedAt - c.bookAt ||
		c.ageMs > 2000 ||
		!count(c.roundTripMs) ||
		c.roundTripMs !== c.receivedAt - c.requestAt ||
		c.roundTripMs > 2000
	)
		return null;
	const published =
		close(c.requestAt + delay - grid.publicationDelayMs) +
		grid.publicationDelayMs;
	if (
		c.revision !==
			(published - grid.publicationDelayMs - grid.startAt) / grid.intervalMs ||
		c.bookAt < published ||
		(delay !== 0 && c.receivedAt >= published + grid.intervalMs)
	)
		return null;
	const long = position.side === "LONG";
	const sign = long ? 1 : -1;
	const top = long ? c.bid : c.ask;
	if (sign * (c.stop - top) < 0 || sign * (position.stop - c.stop) < 0)
		return null;
	// Only the final revision's contact must use the final stop.
	if (
		published === publication(exit.executedAt) - grid.intervalMs &&
		c.stop !== position.stop
	)
		return null;
	if (c.vwap === null) {
		if (c.slippageBps !== null) return null;
	} else if (
		!positive(c.vwap) ||
		sign * (c.vwap - top) > top * 8 * Number.EPSILON ||
		c.slippageBps === null ||
		!Number.isFinite(c.slippageBps) ||
		Math.abs(c.slippageBps - ((sign * (c.stop - c.vwap)) / c.stop) * 10000) >
			tolerance
	)
		return null;
	if (misses || samples !== expected) return "INCOMPLETE";
	if (c.receivedAt >= exit.executedAt) return "AT_OR_AFTER_EXIT";
	return c.vwap === null ? "INSUFFICIENT_DEPTH" : "PRICED";
}

function leg(
	track: Track,
	category: Category,
	signed: number,
	exit: Fill,
	paired: boolean,
) {
	const price = paired ? track.contact!.vwap! : null;
	const fee = price === null ? null : Math.abs(signed) * price * 0.0006;
	return {
		category,
		contact: track.contact && { ...track.contact },
		samples: track.samples,
		misses: track.misses,
		fee,
		netDelta:
			price === null ? null : signed * (price - exit.price) + exit.fee - fee!,
	};
}

function breakdown(values: readonly number[]) {
	let advantage = 0,
		sacrificed = 0,
		better = 0,
		worse = 0,
		equal = 0;
	for (const x of values) {
		advantage += Math.max(0, x);
		sacrificed += Math.max(0, -x);
		if (Math.abs(x) <= tolerance) equal++;
		else if (x > 0) better++;
		else worse++;
	}
	return {
		advantage: values.length ? advantage : null,
		sacrificed: values.length ? sacrificed : null,
		better,
		worse,
		equal,
	};
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const pairedSum = (values: readonly number[]) =>
	values.length ? sum(values) : null;

/** Same priced pairs for both alternatives. Gross positive and negative deltas
 * are accumulated before netting, with a positive magnitude for sacrifices. */
function resolveMetrics(
	trades: readonly PaperStopDayTrade[],
	delay: DispatchDelay,
) {
	if (!Array.isArray(trades)) return reject("INVALID_SETTLEMENT");
	const fast = categories(),
		slow = categories();
	const pairs = {
		INCOMPLETE: categories(),
		NO_CONTACT: categories(),
		INSUFFICIENT_DEPTH: categories(),
		AT_OR_AFTER_EXIT: categories(),
		PRICED: categories(),
	};
	const used = new Map<string, Set<string>>();
	const details = [];
	for (const trade of trades as readonly PaperStopDayTrade[]) {
		if (!trade?.position || !grid.products.some((id) => id === trade.productId))
			return reject("INVALID_SETTLEMENT");
		const { position, entry, exit, productId } = trade;
		const { side, quantity, enteredAt } = position;
		if (
			!positive(quantity) ||
			!positive(position.stop) ||
			(side !== "LONG" && side !== "SHORT") ||
			!filled(entry, quantity) ||
			!filled(exit, quantity) ||
			enteredAt !== entry.executedAt ||
			enteredAt >= exit.executedAt ||
			exit.protection !== null
		)
			return reject("INVALID_SETTLEMENT");
		if (
			entry.protection &&
			(entry.protection.side !== side ||
				entry.protection.enteredAt !== enteredAt)
		)
			return reject("INVALID_SETTLEMENT");
		const ids = used.get(productId) ?? new Set<string>();
		if (
			entry.clientOrderId === exit.clientOrderId ||
			ids.has(entry.clientOrderId) ||
			ids.has(exit.clientOrderId)
		)
			return reject("DUPLICATE");
		used.set(productId, ids.add(entry.clientOrderId).add(exit.clientOrderId));
		const a = classify(
				trade.fast,
				position,
				exit,
				grid.observers.FAST_5,
				delay,
			),
			b = classify(trade.slow, position, exit, grid.observers.FAST_15, delay);
		if (!a || !b) return reject("INVALID_TRACK");
		const f = trade.fast.contact,
			s = trade.slow.contact;
		if (f && s) {
			// One frame serves both tracks when their first contacts coincide.
			if (
				f.requestAt === s.requestAt &&
				(f.bid !== s.bid ||
					f.ask !== s.ask ||
					f.vwap !== s.vwap ||
					f.stop !== s.stop ||
					f.bookAt !== s.bookAt ||
					f.receivedAt !== s.receivedAt)
			)
				return reject("INVALID_TRACK");
			if (f.revision === s.revision && f.stop !== s.stop)
				return reject("INVALID_TRACK");
		}
		const paired = a === "PRICED" && b === "PRICED";
		const signed = side === "LONG" ? quantity : -quantity;
		const paperNet = signed * (exit.price - entry.price) - entry.fee - exit.fee;
		if (!positive(quantity * entry.price) || !positive(quantity * exit.price))
			return reject("NUMERIC_RANGE");
		fast[a]++;
		slow[b]++;
		pairs[a][b]++;
		details.push({
			productId,
			side,
			quantity,
			enteredAt,
			entryId: entry.clientOrderId,
			entryPrice: entry.price,
			entryFee: entry.fee,
			exitedAt: exit.executedAt,
			exitId: exit.clientOrderId,
			exitPrice: exit.price,
			exitFee: exit.fee,
			paperNet,
			paired,
			fast: leg(trade.fast, a, signed, exit, paired),
			slow: leg(trade.slow, b, signed, exit, paired),
		});
	}
	for (const product of used.keys()) {
		const ordered = details
			.filter((t) => t.productId === product)
			.sort((a, b) => a.enteredAt - b.enteredAt);
		if (
			ordered.some(
				(t, i) =>
					i > 0 && close(t.enteredAt) <= close(ordered[i - 1]!.exitedAt),
			)
		)
			return reject("INVALID_SETTLEMENT");
	}
	const paperNet = sum(details.map((d) => d.paperNet)),
		entryFees = sum(details.map((d) => d.entryFee)),
		exitFees = sum(details.map((d) => d.exitFee));
	const priced = details.filter((d) => d.paired);
	const x = priced.map((d) => d.fast.netDelta!),
		y = priced.map((d) => d.slow.netDelta!);
	const differences = priced.map((d) => d.fast.netDelta! - d.slow.netDelta!);
	const paired = {
		count: priced.length,
		paperNet: pairedSum(priced.map((d) => d.paperNet)),
		entryFees: pairedSum(priced.map((d) => d.entryFee)),
		exitFees: pairedSum(priced.map((d) => d.exitFee)),
		fastDelta: pairedSum(x),
		slowDelta: pairedSum(y),
		difference: pairedSum(differences),
		fast: { ...breakdown(x), fees: pairedSum(priced.map((d) => d.fast.fee!)) },
		slow: { ...breakdown(y), fees: pairedSum(priced.map((d) => d.slow.fee!)) },
		spread: breakdown(differences),
	};
	if (
		[
			paperNet,
			entryFees,
			exitFees,
			...Object.values(paired),
			...Object.values(paired.fast),
			...Object.values(paired.slow),
			...Object.values(paired.spread),
		].some((n) => typeof n === "number" && !Number.isFinite(n))
	)
		return reject("NUMERIC_RANGE");
	return {
		ok: true,
		scope: grid.transport,
		closed: details.length,
		paperNet,
		entryFees,
		exitFees,
		fast,
		slow,
		pairs,
		paired,
		details,
	} as const;
}

export function resolvePaperStopDayMetrics(
	trades: readonly PaperStopDayTrade[],
) {
	return resolveMetrics(trades, 0);
}

export function resolvePaperStopHandoffMetrics(
	trades: readonly PaperStopDayTrade[],
) {
	return resolveMetrics(trades, STOP_HANDOFF_DELAY_MS);
}
