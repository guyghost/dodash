import { ABC_EXPERIMENT as grid } from "./paper-abc-experiment.calendar.js";
import type { PaperStopBridgeSummary as Summary } from "./paper-stop-bridge.js";

type Code = "INVALID_SUMMARY" | "DUPLICATE" | "NUMERIC_RANGE";
const reject = (code: Code) => ({ ok: false, code }) as const;
const counts = () => ({
	INCOMPLETE: 0,
	NO_CONTACT: 0,
	INSUFFICIENT_DEPTH: 0,
	PRICED: 0,
});
type Category = keyof ReturnType<typeof counts>;
const tolerance = 1e-8;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const nonnegative = (n: number) => Number.isFinite(n) && n >= 0;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const id = (value: string) =>
	typeof value === "string" && value.trim().length > 0;
const revision = (at: number) =>
	Math.floor((at - grid.startAt) / grid.intervalMs);
const onClose = (at: number) =>
	count(at) &&
	at >= grid.firstClose &&
	at <= grid.endAt + 1 &&
	(at - grid.startAt) % grid.intervalMs <= 1;
function checkAmount(value: number | null, expected: number): Code | null {
	if (typeof value !== "number") return "INVALID_SUMMARY";
	if (!Number.isFinite(value) || !Number.isFinite(expected))
		return "NUMERIC_RANGE";
	return Math.abs(value - expected) <= tolerance ? null : "INVALID_SUMMARY";
}
function validateTrack(
	row: Summary,
	track: Summary["fast"],
	cadence: number,
	signed: number,
): Code | null {
	if (!track) return "INVALID_SUMMARY";
	const { contact: c, complete, misses, samples, netDelta } = track;
	const first = revision(row.enteredAt),
		last = revision(row.exitedAt);
	const capacity = (last - first) * (grid.intervalMs / cadence);
	if (
		typeof complete !== "boolean" ||
		!count(misses) ||
		!count(samples) ||
		samples + misses > capacity ||
		(complete && samples === 0)
	)
		return "INVALID_SUMMARY";
	if (c === null) return netDelta === null ? null : "INVALID_SUMMARY";
	if (
		!c ||
		!samples ||
		!count(c.misses) ||
		c.misses > misses ||
		c.quantity !== row.quantity ||
		!positive(c.stop) ||
		!positive(c.bid) ||
		!positive(c.ask) ||
		c.bid >= c.ask
	)
		return "INVALID_SUMMARY";
	const { requestAt, receivedAt, bookAt } = c;
	if (
		!count(requestAt) ||
		requestAt % cadence !== 0 ||
		requestAt < row.enteredAt ||
		samples + misses > Math.floor((requestAt - row.enteredAt) / cadence) + 1 ||
		c.revision !== revision(requestAt) ||
		c.revision >= last ||
		!count(bookAt) ||
		bookAt < row.enteredAt ||
		bookAt < grid.startAt + c.revision * grid.intervalMs ||
		!count(receivedAt) ||
		c.ageMs !== receivedAt - bookAt ||
		!count(c.ageMs) ||
		c.ageMs > 2000 ||
		c.roundTripMs !== receivedAt - requestAt ||
		!count(c.roundTripMs) ||
		c.roundTripMs > 2000
	)
		return "INVALID_SUMMARY";
	const long = row.side === "LONG";
	if (long ? c.bid > c.stop : c.ask < c.stop) return "INVALID_SUMMARY";
	const { vwap, slippageBps } = c;
	if (vwap === null)
		return slippageBps === null && netDelta === null ? null : "INVALID_SUMMARY";
	if (!positive(vwap) || slippageBps === null) return "INVALID_SUMMARY";
	const slippage = ((long ? c.stop - vwap : vwap - c.stop) / c.stop) * 10000;
	if (!Number.isFinite(slippage) || !Number.isFinite(slippageBps))
		return "NUMERIC_RANGE";
	if (
		Math.abs(slippageBps - slippage) > tolerance ||
		(long
			? vwap > c.bid * (1 + 8 * Number.EPSILON)
			: vwap < c.ask * (1 - 8 * Number.EPSILON))
	)
		return "INVALID_SUMMARY";
	const notional = row.quantity * vwap;
	if (!positive(notional)) return "NUMERIC_RANGE";
	if (row.missingPublication)
		return netDelta === null ? null : "INVALID_SUMMARY";
	// Même après un trou, le diagnostic doit correspondre au règlement, avant exclusion.
	return checkAmount(
		netDelta,
		signed * (vwap - row.exitPrice) + row.exitFee - notional * 0.0006,
	);
}
function validate(row: Summary): Code | null {
	if (
		!row ||
		!grid.products.some((p) => p === row.productId) ||
		!id(row.entryId) ||
		!id(row.exitId) ||
		row.entryId === row.exitId ||
		!onClose(row.enteredAt) ||
		!onClose(row.exitedAt) ||
		revision(row.enteredAt) >= revision(row.exitedAt) ||
		typeof row.missingPublication !== "boolean" ||
		(row.side !== "LONG" && row.side !== "SHORT") ||
		!positive(row.quantity) ||
		!positive(row.entryPrice) ||
		!positive(row.exitPrice) ||
		!nonnegative(row.entryFee) ||
		!nonnegative(row.exitFee)
	)
		return "INVALID_SUMMARY";
	if (
		!positive(row.quantity * row.entryPrice) ||
		!positive(row.quantity * row.exitPrice)
	)
		return "NUMERIC_RANGE";
	const signed = row.side === "LONG" ? row.quantity : -row.quantity;
	return (
		checkAmount(
			row.paperNet,
			signed * (row.exitPrice - row.entryPrice) - row.entryFee - row.exitFee,
		) ??
		validateTrack(row, row.fast, 5000, signed) ??
		validateTrack(row, row.slow, 15000, signed)
	);
}
function classify(track: Summary["fast"], missing: boolean): Category {
	if (missing || !track.complete || track.misses > 0) return "INCOMPLETE";
	if (!track.contact) return "NO_CONTACT";
	return track.contact.vwap === null ? "INSUFFICIENT_DEPTH" : "PRICED";
}

/** Les montants comparatifs ont tous le même dénominateur : PRICED × PRICED. */
export function resolvePaperStopComparison(closed: readonly Summary[]) {
	if (!Array.isArray(closed)) return reject("INVALID_SUMMARY");
	const ids = new Map<string, Set<string>>();
	const fast = counts(),
		slow = counts();
	const pairs = {
		INCOMPLETE: counts(),
		NO_CONTACT: counts(),
		INSUFFICIENT_DEPTH: counts(),
		PRICED: counts(),
	};
	let paperNet = 0,
		pairedNet = 0,
		fastDelta = 0,
		slowDelta = 0,
		better = 0,
		worse = 0,
		equal = 0;
	for (const row of closed as readonly Summary[]) {
		const issue = validate(row);
		if (issue) return reject(issue);
		const used = ids.get(row.productId) ?? new Set<string>();
		if (used.has(row.entryId) || used.has(row.exitId))
			return reject("DUPLICATE");
		ids.set(row.productId, used.add(row.entryId).add(row.exitId));
		const a = classify(row.fast, row.missingPublication),
			b = classify(row.slow, row.missingPublication);
		fast[a]++;
		slow[b]++;
		pairs[a][b]++;
		paperNet += row.paperNet;
		if (a !== "PRICED" || b !== "PRICED") continue;
		const x = row.fast.netDelta!,
			y = row.slow.netDelta!;
		pairedNet += row.paperNet;
		fastDelta += x;
		slowDelta += y;
		if (!Number.isFinite(x - y)) return reject("NUMERIC_RANGE");
		if (Math.abs(x - y) <= tolerance) equal++;
		else if (x > y) better++;
		else worse++;
	}
	// Une révision du pont ne peut pas à la fois clôturer et rouvrir le même produit.
	for (const product of grid.products) {
		const rows = (closed as readonly Summary[])
			.filter((row) => row.productId === product)
			.sort((a, b) => a.enteredAt - b.enteredAt);
		if (
			rows.some(
				(row, i) =>
					i > 0 && revision(row.enteredAt) <= revision(rows[i - 1]!.exitedAt),
			)
		)
			return reject("INVALID_SUMMARY");
	}
	const difference = fastDelta - slowDelta;
	if (
		![paperNet, pairedNet, fastDelta, slowDelta, difference].every(
			Number.isFinite,
		)
	)
		return reject("NUMERIC_RANGE");
	const count = pairs.PRICED.PRICED;
	return {
		ok: true,
		closed: closed.length,
		paperNet,
		fast,
		slow,
		pairs,
		paired: {
			count,
			paperNet: count ? pairedNet : null,
			fastDelta: count ? fastDelta : null,
			slowDelta: count ? slowDelta : null,
			difference: count ? difference : null,
			better,
			worse,
			equal,
		},
	} as const;
}
