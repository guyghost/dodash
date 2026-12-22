const phases = ["BLOCK_5", "BLOCK_10", "BLOCK_30", "ENGINE"] as const;
const durations = [5000, 10000, 30000, 0] as const;
const products = ["SOL-USD", "ETH-USD"] as const;
const boundary = 90_000,
	limit = 120_000,
	fastMs = 5000,
	slowMs = 15000;
// Le dernier créneau sous l'ancien stop est celui de +90 s inclus.
const preCount = (boundary / fastMs + 1) * products.length;
type Product = (typeof products)[number];
type Phase = Readonly<{
	name: (typeof phases)[number];
	startMs: number;
	endMs: number;
}>;
type Tick = Readonly<{
	productId: Product;
	slotMs: number;
	actualMs: number;
	read: boolean;
}>;
type Track = { samples: number; misses: number; contactMs: number | null };
type Relay = Readonly<{
	productId: Product;
	fast: Readonly<Track>;
	slow: Readonly<Track>;
	flat: boolean;
}>;
export type PaperStopConcurrencyTrace = Readonly<{
	phases: readonly Phase[];
	engineOk: boolean;
	publishedMs: number;
	endedMs: number;
	cleaned: boolean;
	ticks: readonly Tick[];
	tracks: readonly Relay[];
}>;
const invalid = Object.freeze({ status: "INVALID_TRACE" } as const);
const time = (value: number) =>
	Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const empty = (): Track => ({ samples: 0, misses: 0, contactMs: null });
function same(actual: Readonly<Track>, expected: Track) {
	return (
		actual &&
		actual.samples === expected.samples &&
		actual.misses === expected.misses &&
		actual.contactMs === expected.contactMs
	);
}
function record(track: Track, tick: Tick, after: boolean) {
	if (!tick.read) track.misses++;
	else {
		track.samples++;
		if (after) track.contactMs = tick.slotMs;
	}
}
function coverage(trace: PaperStopConcurrencyTrace) {
	const overlaps = { BLOCK_5: 0, BLOCK_10: 0, BLOCK_30: 0, ENGINE: 0 };
	if (trace.phases.length === 0 && !trace.engineOk) return overlaps;
	if (trace.phases.length !== phases.length) return null;
	let previous = trace.ticks[1]!.actualMs;
	for (const [i, name] of phases.entries()) {
		const phase = trace.phases[i];
		if (phase?.name !== name) return null;
		const { startMs, endMs } = phase;
		if (
			!time(startMs) ||
			!time(endMs) ||
			startMs < previous ||
			endMs <= startMs ||
			endMs > trace.endedMs ||
			endMs - startMs < durations[i]! - 1
		)
			return null;
		previous = endMs;
		for (const { read, actualMs } of trace.ticks) {
			if (read && startMs <= actualMs && actualMs < endMs) overlaps[name]++;
		}
	}
	return overlaps;
}

/** Vérification indépendante des départs réels et des compteurs des deux relais. */
export function resolvePaperStopConcurrency(trace: PaperStopConcurrencyTrace) {
	if (!trace || ![trace.phases, trace.tracks, trace.ticks].every(Array.isArray))
		return invalid;
	const { publishedMs, endedMs, engineOk, cleaned, ticks, tracks } = trace;
	if (
		typeof engineOk !== "boolean" ||
		typeof cleaned !== "boolean" ||
		!time(publishedMs) ||
		publishedMs < boundary + 1 ||
		publishedMs >= limit ||
		!time(endedMs) ||
		endedMs < publishedMs ||
		tracks.length !== 2 ||
		ticks.length < preCount ||
		ticks.length > preCount + 5
	)
		return invalid;
	const expected = {
		"SOL-USD": { fast: empty(), slow: empty() },
		"ETH-USD": { fast: empty(), slow: empty() },
	};
	const published = Math.ceil(publishedMs);
	let fastSlot = Math.ceil(published / fastMs) * fastMs,
		slowSlot = Math.ceil(published / slowMs) * slowMs;
	const publicationMisses = {
		fast: (fastSlot - boundary) / fastMs - 1,
		slow: (slowSlot - boundary) / slowMs - 1,
	};
	for (const { fast, slow } of Object.values(expected)) {
		fast.misses = publicationMisses.fast;
		slow.misses = publicationMisses.slow;
	}
	let previous = 0,
		preReads = 0,
		postReads = 0;
	const lags: number[] = [];
	for (const [i, tick] of trace.ticks.entries()) {
		if (!tick) return invalid;
		const { productId, slotMs, actualMs, read } = tick;
		if (
			!time(actualMs) ||
			!time(slotMs) ||
			actualMs < previous ||
			actualMs >= limit ||
			actualMs > endedMs
		)
			return invalid;
		const lag = actualMs - slotMs;
		const onTime = lag >= 0 && lag <= 500;
		if (lag < 0 || read !== onTime) return invalid;
		previous = actualMs;
		lags.push(lag);
		if (i < preCount) {
			if (
				productId !== products[i % 2] ||
				slotMs !== Math.floor(i / 2) * fastMs ||
				actualMs > publishedMs
			)
				return invalid;
			const { fast, slow } = expected[productId];
			record(fast, tick, false);
			if (slotMs % slowMs === 0) record(slow, tick, false);
			if (read) preReads++;
		} else {
			if (productId !== "SOL-USD" || slotMs !== Math.min(fastSlot, slowSlot))
				return invalid;
			const { fast, slow } = expected[productId];
			// Une seule lecture satisfait les deux cadences si leurs créneaux coïncident.
			if (slotMs === fastSlot) {
				record(fast, tick, true);
				fastSlot = read ? limit : fastSlot + fastMs;
			}
			if (slotMs === slowSlot) {
				record(slow, tick, true);
				slowSlot = read ? limit : slowSlot + slowMs;
			}
			if (read) postReads++;
		}
	}
	const overlaps = coverage(trace);
	if (!overlaps) return invalid;
	let handoff = true;
	for (const product of products) {
		const actual = trace.tracks.find((t) => t?.productId === product),
			target = expected[product];
		if (
			!actual ||
			typeof actual.flat !== "boolean" ||
			!same(actual.fast, target.fast) ||
			!same(actual.slow, target.slow)
		)
			return invalid;
		if (actual.flat !== (product === "ETH-USD")) handoff = false;
	}
	const reads = preReads + postReads,
		misses = ticks.length - reads;
	const sol = expected["SOL-USD"];
	const pass =
		cleaned &&
		engineOk &&
		handoff &&
		endedMs < limit &&
		trace.phases.at(-1)!.endMs < boundary &&
		Object.values(overlaps).every((n) => n > 0) &&
		misses === 0 &&
		publicationMisses.fast === 0 &&
		publicationMisses.slow === 0 &&
		sol.fast.contactMs !== null &&
		sol.slow.contactMs !== null;
	lags.sort((a, b) => a - b);
	const middle = Math.floor(lags.length / 2);
	const medianLagMs =
		lags.length % 2 ? lags[middle]! : (lags[middle - 1]! + lags[middle]!) / 2;
	return {
		status: pass ? "PASS" : "DEGRADED",
		overlaps,
		reads,
		misses,
		preReads,
		postReads,
		publicationMisses,
		maxLagMs: lags.at(-1)!,
		medianLagMs,
	} as const;
}
