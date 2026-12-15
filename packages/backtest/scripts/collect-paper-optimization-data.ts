/**
 * Collecte en lecture seule des bougies publiques Hyperliquid pour la campagne
 * models/paper-optimization-campaign.md, validation d'intégrité stricte et
 * écriture avec SHA-256 dans docs/analysis/evidence-paper-optimization-2026-12-15/.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
	createCandle,
	createProductId,
	TIMEFRAME_MILLISECONDS,
	validateMarketDataIntegrity,
	type Candle,
	type Timeframe,
} from "@dodash/domain";

const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";
const USER_AGENT = "dodash-research/0.1 (read-only backtest campaign)";

const PRODUCTS = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"] as const;
const TIMEFRAMES: readonly {
	readonly timeframe: Timeframe;
	readonly hlInterval: string;
	readonly count: number;
}[] = [
	{ timeframe: "FIVE_MINUTE", hlInterval: "5m", count: 5000 },
	{ timeframe: "FIFTEEN_MINUTE", hlInterval: "15m", count: 5000 },
	{ timeframe: "ONE_HOUR", hlInterval: "1h", count: 5000 },
	{ timeframe: "ONE_DAY", hlInterval: "1d", count: 2500 },
];

interface RawHlCandle {
	readonly t: number;
	readonly o: string;
	readonly h: string;
	readonly l: string;
	readonly c: string;
	readonly v: string;
	readonly s: string;
}

const fetchHl = async (
	coin: string,
	interval: string,
	startTime: number,
	endTime: number,
): Promise<readonly RawHlCandle[]> => {
	const response = await fetch(HYPERLIQUID_INFO_URL, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"user-agent": USER_AGENT,
		},
		body: JSON.stringify({
			type: "candleSnapshot",
			req: { coin, interval, startTime, endTime },
		}),
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status} for ${coin} ${interval}`);
	}
	return (await response.json()) as RawHlCandle[];
};

const toDomainCandles = (
	raws: readonly RawHlCandle[],
	durationMs: number,
	nowMs: number,
): readonly Candle[] => {
	const out: Candle[] = [];
	for (const raw of raws) {
		if (raw.t + durationMs > nowMs) continue; // exclut bougie ouverte
		const candle = createCandle({
			start: raw.t,
			open: Number(raw.o),
			high: Number(raw.h),
			low: Number(raw.l),
			close: Number(raw.c),
			volume: Number(raw.v),
		});
		if (!candle.ok) {
			throw new Error(`Invalid candle at ${raw.t}: ${JSON.stringify(candle.error)}`);
		}
		out.push(candle.value);
	}
	return out.sort((a, b) => a.start - b.start);
};

const alignCommonRange = (
	byProduct: Readonly<Record<string, readonly Candle[]>>,
	intervalMs: number,
): {
	readonly startAt: number;
	readonly endAt: number;
	readonly candlesByProduct: Record<string, readonly Candle[]>;
} => {
	const entries = Object.entries(byProduct);
	if (entries.length === 0) {
		throw new Error("Cannot align common range: no product series provided");
	}
	const starts: number[] = [];
	const ends: number[] = [];
	for (const [productId, series] of entries) {
		const first = series[0];
		const last = series.at(-1);
		if (!first || !last) {
			throw new Error(
				`Cannot align common range: empty candle series for ${productId}`,
			);
		}
		starts.push(first.start);
		ends.push(last.start);
	}
	const commonFirstStart = Math.max(...starts);
	const commonLastStart = Math.min(...ends);
	if (commonFirstStart > commonLastStart) {
		throw new Error(
			`Cannot align common range: disjoint series (${commonFirstStart} > ${commonLastStart})`,
		);
	}
	const aligned: Record<string, readonly Candle[]> = {};
	for (const [productId, series] of entries) {
		const sliced = series.filter(
			(c) => c.start >= commonFirstStart && c.start <= commonLastStart,
		);
		const check = validateMarketDataIntegrity(sliced, intervalMs, null);
		if (!check.ok) {
			throw new Error(
				`Integrity check failed for ${productId}: ${JSON.stringify(check.error)}`,
			);
		}
		aligned[productId] = check.value;
	}
	const count = aligned[PRODUCTS[0]]!.length;
	for (const productId of PRODUCTS) {
		if (aligned[productId]!.length !== count) {
			throw new Error(`Misaligned length for ${productId}`);
		}
	}
	return {
		startAt: commonFirstStart,
		endAt: commonLastStart + intervalMs,
		candlesByProduct: aligned,
	};
};

const main = async (): Promise<void> => {
	const nowMs = Date.now();
	const root = dirname(fileURLToPath(import.meta.url));
	const outDir = resolve(
		root,
		"../../../docs/analysis/evidence-paper-optimization-2026-12-15",
	);
	await mkdir(outDir, { recursive: true });

	const manifest: Record<string, unknown> = {
		fetchedAt: new Date(nowMs).toISOString(),
		source: "hyperliquid",
		endpoint: HYPERLIQUID_INFO_URL,
		timeframes: {},
	};

	for (const tf of TIMEFRAMES) {
		const intervalMs = TIMEFRAME_MILLISECONDS[tf.timeframe];
		const rawByProduct: Record<string, readonly Candle[]> = {};
		for (const productStr of PRODUCTS) {
			const productId = createProductId(productStr);
			if (!productId.ok) throw new Error(`Invalid product ${productStr}`);
			const coin = productStr.split("-")[0]!;
			const startTime = nowMs - tf.count * intervalMs;
			const raws = await fetchHl(coin, tf.hlInterval, startTime, nowMs);
			rawByProduct[productStr] = toDomainCandles(raws, intervalMs, nowMs);
		}
		const aligned = alignCommonRange(rawByProduct, intervalMs);
		const filePayload = {
			source: "hyperliquid",
			timeframe: tf.timeframe,
			intervalMs,
			startAt: aligned.startAt,
			endAt: aligned.endAt,
			candleCount: aligned.candlesByProduct[PRODUCTS[0]]!.length,
			products: aligned.candlesByProduct,
		};
		const serialized = `${JSON.stringify(filePayload)}\n`;
		const sha256 = createHash("sha256").update(serialized).digest("hex");
		const fileName = `candles-${tf.hlInterval}.json`;
		await writeFile(resolve(outDir, fileName), serialized, "utf8");
		(manifest.timeframes as Record<string, unknown>)[tf.timeframe] = {
			file: fileName,
			sha256,
			intervalMs,
			startAt: aligned.startAt,
			endAt: aligned.endAt,
			startIso: new Date(aligned.startAt).toISOString(),
			endIso: new Date(aligned.endAt).toISOString(),
			candleCount: filePayload.candleCount,
		};
		console.log(
			`${tf.timeframe}: ${filePayload.candleCount} candles [${new Date(aligned.startAt).toISOString()} .. ${new Date(aligned.endAt).toISOString()}) sha256=${sha256.slice(0, 12)}`,
		);
	}

	await writeFile(
		resolve(outDir, "datasets-manifest.json"),
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf8",
	);
};

main().catch((err) => {
	console.error(err);
	process.exitCode = 1;
});
