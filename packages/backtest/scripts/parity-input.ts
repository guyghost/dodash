import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Candle, validateMarketDataIntegrity } from "@dodash/domain";
import type { IndicatorSnapshot } from "@dodash/indicators-prolog";
import {
	type BreakoutDiagnostic,
	DEFAULT_PAPER_SIGNAL_POLICY,
	type PaperBreakEvenDiagnostic,
} from "@dodash/models";
import type { StrategyRegistry } from "@dodash/strategies";
import {
	abcConfig as config,
	strategies,
	strategyOptions,
} from "./parity-config.js";
import { rollingIndicators } from "./parity-indicators.js";

const archive = new URL(
	"../../../docs/analysis/evidence-paper-optimization-2026-12-15/",
	import.meta.url,
);
const digest = (raw: string | Buffer) =>
	createHash("sha256").update(raw).digest("hex");
const datasetHash =
	"f6cf5d65d563e21c216b51777fd36173b0bfc10ad8b2ddda7af23286f34e18cc";
const { intervalMs, products, warmup, indicators } = config;
const startAt = 1_795_841_400_000;
const candleCount = 4_999;
const endAt = startAt + candleCount * intervalMs;

type Series = Readonly<Record<string, readonly Candle[]>>;
type Leaders = Readonly<Record<number, IndicatorSnapshot>>;
export type ParityRun = Readonly<
	typeof config & {
		readonly breakEvenDiagnostic?: PaperBreakEvenDiagnostic;
		readonly breakoutDiagnostic?: BreakoutDiagnostic;
		scope: "PRODUCT" | "PORTFOLIO";
		datasetHash: string;
		configHash: string;
		candles: Series;
		strategies: StrategyRegistry;
		snapshots: Readonly<Record<string, readonly (IndicatorSnapshot | null)[]>>;
		leaderIndicatorsByStart: Leaders;
	}
>;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validWindow(value: unknown) {
	return (
		record(value) &&
		value.intervalMs === intervalMs &&
		value.startAt === startAt &&
		value.endAt === endAt &&
		value.candleCount === candleCount
	);
}

/** PA1 : contrôle structurel indépendant de la vérification des octets archivés. */
export function validateParityDataset(data: unknown): Series {
	if (
		!record(data) ||
		!validWindow(data) ||
		data.source !== "hyperliquid" ||
		data.timeframe !== "FIVE_MINUTE" ||
		!record(data.products) ||
		Object.keys(data.products).length !== products.length
	)
		throw new Error("INPUT");
	const result: Record<string, readonly Candle[]> = {};
	for (const product of products) {
		const series = data.products[product];
		if (
			!Array.isArray(series) ||
			series.length !== candleCount ||
			!series.every(
				(candle): candle is Candle =>
					record(candle) &&
					["start", "open", "high", "low", "close", "volume"].every(
						(field) => typeof candle[field] === "number",
					),
			) ||
			series[0]?.start !== startAt
		)
			throw new Error("INPUT");
		const validated = validateMarketDataIntegrity(series, intervalMs, null);
		if (!validated.ok) throw new Error("INPUT");
		result[product] = validated.value;
	}
	return Object.freeze(result);
}

export function parseParityArchive(manifest: unknown, bytes: Buffer): Series {
	if (
		!record(manifest) ||
		manifest.source !== "hyperliquid" ||
		!record(manifest.timeframes)
	)
		throw new Error("INPUT");
	const entry = manifest.timeframes.FIVE_MINUTE;
	if (
		!record(entry) ||
		!validWindow(entry) ||
		entry.file !== "candles-5m.json" ||
		entry.sha256 !== datasetHash ||
		digest(bytes) !== datasetHash
	)
		throw new Error("INPUT");
	return validateParityDataset(JSON.parse(new TextDecoder().decode(bytes)));
}

type Prepared = Pick<ParityRun, "snapshots" | "leaderIndicatorsByStart">;
function prepare(candles: Series): Prepared {
	const snapshots: Record<string, readonly (IndicatorSnapshot | null)[]> = {};
	const leaders: Record<number, IndicatorSnapshot> = {};
	for (const product of products) {
		const series = candles[product]!;
		const values = rollingIndicators(series, indicators).map((snapshot, i) =>
			i < warmup - 1 ? null : snapshot,
		);
		if (values.length !== series.length) throw new Error("INPUT");
		for (const [i, snapshot] of values.entries()) {
			if (i < warmup - 1) continue;
			// Le snapshot 199 est le précédent de la première décision. Dans le moteur,
			// candleClosedAt identifie le start de la bougie et non l'heure du réveil.
			if (
				!snapshot ||
				snapshot.candleClosedAt !== series[i]?.start ||
				!indicators.returnPeriods.every((period) =>
					Number.isFinite(snapshot.periodicReturns?.[period]),
				) ||
				Object.values(snapshot).some(
					(value) => typeof value === "number" && !Number.isFinite(value),
				)
			) {
				throw new Error("INPUT");
			}
			Object.freeze(snapshot.periodicReturns);
			Object.freeze(snapshot);
			if (product === "BTC-USD") leaders[snapshot.candleClosedAt] = snapshot;
		}
		snapshots[product] = Object.freeze(values);
	}
	return {
		snapshots: Object.freeze(snapshots),
		leaderIndicatorsByStart: Object.freeze(leaders),
	};
}

// Même source vérifiée à chaque chargement ; jamais de cache d'intentions ou de décisions.
let prepared: Prepared | undefined;
export async function loadParityInput(
	scope: "PRODUCT" | "PORTFOLIO",
): Promise<ParityRun> {
	const [manifest, bytes] = await Promise.all([
		readFile(new URL("datasets-manifest.json", archive), "utf8"),
		readFile(new URL("candles-5m.json", archive)),
	]);
	const candles = parseParityArchive(JSON.parse(manifest), bytes);
	prepared ??= prepare(candles);
	return parityRun(scope, candles, datasetHash, prepared);
}

/** P1.1b : préparation indépendante, sans lire ni alimenter le cache P0. */
export function preparePortfolioInput(
	candles: Series,
	hash: string,
): ParityRun {
	return parityRun("PORTFOLIO", candles, hash, prepare(candles));
}

function parityRun(
	scope: ParityRun["scope"],
	candles: Series,
	hash: string,
	snapshots: Prepared,
): ParityRun {
	const configHash = digest(
		JSON.stringify({
			scope,
			...config,
			strategyOptions,
			defaults: DEFAULT_PAPER_SIGNAL_POLICY,
			leader: "BTC-USD",
			exogenous: "NONE",
			history: "ROLLING",
		}),
	);
	return Object.freeze({
		...config,
		...snapshots,
		scope,
		datasetHash: hash,
		configHash,
		candles,
		strategies: strategies(candles["BTC-USD"]![warmup]!.start),
	});
}
