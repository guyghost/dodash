import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { type Candle, validateCandleSeries } from "@dodash/domain";
import {
	DEFAULT_INDICATOR_CONFIG,
	type IndicatorConfig,
	type IndicatorSnapshot,
	requiredIndicatorCandles,
} from "@dodash/indicators-prolog";

const script = fileURLToPath(
	new URL("./parity-indicators.pl", import.meta.url),
);
const checkSource = fileURLToPath(
	new URL("../../indicators-prolog/scripts/embed-prolog.mjs", import.meta.url),
);
const a0: IndicatorConfig = {
	...DEFAULT_INDICATOR_CONFIG,
	emaFastPeriod: 9,
	emaSlowPeriod: 21,
	rsiMode: "WILDER",
	adxWarmupMultiplier: 2,
};

// Même identifiant que hashSnapshot (privé dans indicators-prolog/src/engine.ts).
function snapshotId(
	candles: readonly Candle[],
	config: IndicatorConfig,
): string {
	const source = JSON.stringify({ candles, config, microstructure: null });
	let hash = 0x811c9dc5;
	for (let index = 0; index < source.length; index++) {
		hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
	}
	return `ind-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

type Fields = Omit<
	IndicatorSnapshot,
	| "snapshotId"
	| "candleClosedAt"
	| "tradeVwap"
	| "orderBookVwap"
	| "bidAskSpread"
>;

/** P0.5 uniquement : un processus local par produit, sans état entre les fenêtres. */
export function rollingIndicators(
	candles: readonly Candle[],
	config: IndicatorConfig,
): readonly (IndicatorSnapshot | null)[] {
	if (!isDeepStrictEqual(config, a0)) throw new Error("INVALID_CONFIG");
	if (!candles.length) return [];
	const series = validateCandleSeries(candles);
	if (!series.ok) throw new Error("INVALID_CANDLES");
	const required = requiredIndicatorCandles(config);
	if (candles.length < required) return Array(candles.length).fill(null);

	// Les trois inclusions SWI doivent correspondre exactement au programme embarqué par Tau.
	execFileSync(process.execPath, [checkSource, "--check"]);
	const rows = series.value.map(({ high, low, close, volume }) => [
		high,
		low,
		close,
		volume,
	]);
	const output = execFileSync("swipl", ["-q", "-f", "none", "-s", script], {
		input: JSON.stringify([required, rows]),
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
	});
	const results: (Fields | null)[] = JSON.parse(output);
	if (results.length !== candles.length) throw new Error("PROLOG_QUERY_FAILED");
	return Object.freeze(
		results.map((fields, i) => {
			if ((fields === null) !== i + 1 < required)
				throw new Error("PROLOG_QUERY_FAILED");
			if (fields === null) return null;
			const window = series.value.slice(Math.max(0, i + 1 - 200), i + 1);
			return Object.freeze({
				...fields,
				periodicReturns: Object.freeze(fields.periodicReturns),
				snapshotId: snapshotId(window, config),
				candleClosedAt: series.value[i]!.start,
				tradeVwap: null,
				orderBookVwap: null,
				bidAskSpread: null,
			});
		}),
	);
}
