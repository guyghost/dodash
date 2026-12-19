import {
	computeIndicators,
	type IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import { abcConfig } from "../../../../packages/backtest/scripts/parity-config.js";
import { products, syntheticCandles } from "./indicators-fixture.js";
import { swi } from "./indicators-swi.js";

export { syntheticCandles };
type Snapshots = Record<string, readonly (IndicatorSnapshot | null)[]>;

// The journal hashes serialized books. Canonicalize insertion order only;
// no rounding, missing-field defaults or substitution from the oracle.
function canonical(snapshot: IndicatorSnapshot): IndicatorSnapshot {
	return Object.fromEntries(
		Object.entries(snapshot).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
	) as unknown as IndicatorSnapshot;
}

function prefix(index: number): (IndicatorSnapshot | null)[] {
	return index === 0 ? Array(abcConfig.warmup - 1).fill(null) : [];
}

export async function syntheticBatch(index: number) {
	const closedBatch = syntheticCandles(index);
	const indicators: Snapshots = {};
	// Rebuild the bounded synthetic prefix on cold start. Only closed candles
	// enter Tau. Never run concurrent sessions or keep one alive across wakes.
	const history = Array.from({ length: index + 1 }, (_, i) =>
		i === index ? closedBatch : syntheticCandles(i),
	);
	for (const product of products) {
		const rows = history.flatMap((batch) => batch[product]!);
		const snapshots = prefix(index);
		for (const start of index === 0 ? [0, 1] : [index + 1]) {
			const result = await computeIndicators(
				rows.slice(start, start + abcConfig.warmup),
				abcConfig.indicators,
			);
			if (!result.ok) throw new Error(result.error.code);
			snapshots.push(canonical(result.value));
		}
		indicators[product] = snapshots;
	}
	return { closedBatch, indicators };
}

export function syntheticReference(index: number) {
	const closedBatch = syntheticCandles(index);
	const indicators: Snapshots = {};
	for (const product of products) {
		const snapshots =
			index === 0 ? swi[product].slice(0, 2) : [swi[product][index + 1]!];
		indicators[product] = [...prefix(index), ...snapshots.map(canonical)];
	}
	return { closedBatch, indicators };
}

export function matchesSyntheticReference(
	index: number,
	actual: Awaited<ReturnType<typeof syntheticBatch>>,
): boolean {
	// JSON.stringify would silently turn non-finite outputs into legitimate
	// null fields (e.g. tradeVwap). Reject them before comparing proof bytes.
	const encoded = JSON.stringify(actual, (_key, value) =>
		typeof value === "number" && !Number.isFinite(value)
			? "INVALID_NUMBER"
			: value,
	);
	return encoded === JSON.stringify(syntheticReference(index));
}
