import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
	type Candle,
	createSignal,
	err,
	ok,
	TIMEFRAME_MILLISECONDS,
	validateMarketDataIntegrity,
} from "@dodash/domain";
import type {
	IndicatorConfig,
	IndicatorSnapshot,
} from "@dodash/indicators-prolog";
import {
	type BreakoutDiagnostic,
	DEFAULT_PAPER_SIGNAL_POLICY,
	type PaperBreakEvenDiagnostic,
} from "@dodash/models";
import {
	createBreakoutStrategy,
	createEmaCrossStrategy,
	createRsiReversionStrategy,
	createStrategyRegistry,
	type Strategy,
	type StrategyRegistry,
	withConfidenceCalibration,
	withTargetSignalNotional,
} from "@dodash/strategies";
import { rollingIndicators } from "./parity-indicators.js";

const archive = new URL(
	"../../../docs/analysis/evidence-paper-optimization-2026-12-15/",
	import.meta.url,
);
const digest = (raw: string | Buffer) =>
	createHash("sha256").update(raw).digest("hex");
const datasetHash =
	"f6cf5d65d563e21c216b51777fd36173b0bfc10ad8b2ddda7af23286f34e18cc";
const intervalMs = TIMEFRAME_MILLISECONDS.FIVE_MINUTE;
const startAt = 1_795_841_400_000;
const candleCount = 4_999;
const endAt = startAt + candleCount * intervalMs;
const products: readonly string[] = Object.freeze([
	"BTC-USD",
	"ETH-USD",
	"SOL-USD",
	"XRP-USD",
]);
const warmup = 200;
const indicators: IndicatorConfig = Object.freeze({
	rsiPeriod: 14,
	emaFastPeriod: 9,
	emaSlowPeriod: 21,
	atrPeriod: 14,
	historicalVolatilityPeriod: 20,
	momentumPeriod: 10,
	returnPeriods: Object.freeze([1, 5, 20]),
	vwapPeriod: 20,
	relativeVolumePeriod: 20,
	volumeSpikeThreshold: 2,
	volumeTrendPeriod: 20,
	trendStrengthPeriod: 14,
	rsiMode: "WILDER",
	adxWarmupMultiplier: 2,
});
const portfolioRisk: Readonly<{
	maxGrossExposure: number;
	maxDailyLoss: number;
}> = Object.freeze({
	maxGrossExposure: 20_000,
	maxDailyLoss: 1_000,
});
const risk = Object.freeze({
	...portfolioRisk,
	maxOrderNotional: 2_500,
	maxPositionNotional: 10_000,
	cooldownMs: 300_000,
	stopLossBps: 50,
	takeProfitBps: 150,
	atrStopLossMultiple: 1.8,
	atrTakeProfitMultiple: 3.5,
});
const policy = Object.freeze({
	enabled: true,
	allowShort: true,
	riskBudgetSizing: true,
	executionStyle: "LIMIT_PASSIVE",
	passiveExecution: "NEXT_PRIMARY_CLOSE",
	candleLimit: warmup,
});
const common = {
	baseSize: 0.01,
	positionAware: true,
	allowShort: policy.allowShort,
};
const strategyOptions = {
	rsi: {
		...common,
		id: "rsi-reversion",
		oversold: 30,
		overbought: 70,
		maxTrendStrength: 40,
	},
	ema: { ...common, id: "ema-cross" },
	breakout: { ...common, id: "breakout", lookback: 20, minRelativeVolume: 0.9 },
	emaBreakoutCalibration: "POWER_QUARTER",
	targetSignalNotional: 4_000,
} as const;
const config = {
	products,
	intervalMs,
	warmup,
	initialCapital: 10_000,
	maxDecisionNotional: risk.maxOrderNotional,
	minNetQuantity: 1e-6,
	allowShort: policy.allowShort,
	indicators,
	portfolioRisk,
	risk,
	broker: Object.freeze({ feeBps: 6, makerFeeBps: 1, slippageBps: 2 }),
	policy,
};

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

function gated(strategy: Strategy, decisionStart: number): Strategy {
	const sized = withTargetSignalNotional(
		strategy,
		strategyOptions.targetSignalNotional,
	);
	return {
		id: sized.id,
		evaluate(context) {
			const last = context.candles.at(-1);
			if (last && last.start >= decisionStart) return sized.evaluate(context);
			const hold = createSignal({
				strategyId: sized.id,
				productId: context.productId,
				side: "HOLD",
				confidence: 0,
				suggestedSize: 0,
				reasonCode: "WARMUP_GATE",
			});
			return hold.ok
				? ok(hold.value)
				: err({
						code: "INVALID_STRATEGY_SIGNAL",
						strategyId: sized.id,
						cause: hold.error,
					});
		},
	};
}

function strategies(decisionStart: number): StrategyRegistry {
	const { rsi, ema, breakout, emaBreakoutCalibration } = strategyOptions;
	const registry = createStrategyRegistry([
		gated(createRsiReversionStrategy(rsi), decisionStart),
		gated(
			withConfidenceCalibration(
				createEmaCrossStrategy(ema),
				emaBreakoutCalibration,
			),
			decisionStart,
		),
		gated(
			withConfidenceCalibration(
				createBreakoutStrategy(breakout),
				emaBreakoutCalibration,
			),
			decisionStart,
		),
	]);
	if (!registry.ok) throw new Error("INPUT");
	return registry.value;
}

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
