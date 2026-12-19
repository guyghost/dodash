import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Candle, validateMarketDataIntegrity } from "@dodash/domain";
import { BREAKOUT_CONFIGS, BREAKOUT_HOLDOUT as grid } from "@dodash/models";
import { type ParityRun, preparePortfolioInput } from "./parity-input.js";

export const endpoint = "https://api.hyperliquid.xyz/info";
export const dataFile = "holdout-5m.json";
export const manifestFile = "holdout-manifest.json";

export function requireClosedWindow(now: number) {
	if (!Number.isSafeInteger(now)) throw new Error("INPUT");
	if (now < grid.endAt) throw new Error("WAITING");
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decimal(value: unknown): number {
	if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))
		throw new Error("INPUT");
	return Number(value);
}

// Ne jamais trier, décaler ou tronquer une réponse tardive pour remplir la grille.
export function validateSnapshot(
	product: string,
	raw: unknown,
): readonly Candle[] {
	if (!Array.isArray(raw) || raw.length !== grid.warmup + grid.count)
		throw new Error("INPUT");
	const bars = raw.map((row: unknown, i) => {
		const start = grid.archiveStart + i * grid.intervalMs;
		if (
			!record(row) ||
			row.s !== product.split("-")[0] ||
			row.i !== "5m" ||
			row.t !== start ||
			row.T !== start + grid.intervalMs - 1
		)
			throw new Error("INPUT");
		return {
			start,
			open: decimal(row.o),
			high: decimal(row.h),
			low: decimal(row.l),
			close: decimal(row.c),
			volume: decimal(row.v),
		};
	});
	const checked = validateMarketDataIntegrity(bars, grid.intervalMs, null);
	if (!checked.ok) throw new Error("INPUT");
	return checked.value;
}

export function holdoutManifest(bytes: Buffer, fetchedAt: number) {
	return {
		protocol: "P1.1b",
		source: "hyperliquid",
		endpoint,
		interval: "5m",
		grid,
		fetchedAt,
		file: dataFile,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		configHashes: BREAKOUT_CONFIGS,
	};
}

export const encode = (value: unknown) =>
	Buffer.from(`${JSON.stringify(value)}\n`);

/** Lecture hors ligne : horloge locale, deux fichiers dédiés, aucune donnée P0. */
export async function loadHoldoutInput(directory: string): Promise<ParityRun> {
	const now = Date.now();
	requireClosedWindow(now);
	const entries = await readdir(directory, { withFileTypes: true });
	if (
		entries.length !== 2 ||
		!entries.every(
			(entry) =>
				entry.isFile() && [dataFile, manifestFile].includes(entry.name),
		)
	)
		throw new Error("INPUT");
	const [bytes, proof] = await Promise.all([
		readFile(join(directory, dataFile)),
		readFile(join(directory, manifestFile)),
	]);
	let data: unknown;
	try {
		data = JSON.parse(bytes.toString("utf8"));
	} catch {
		throw new Error("INPUT");
	}
	if (
		!record(data) ||
		typeof data.fetchedAt !== "number" ||
		!Number.isSafeInteger(data.fetchedAt) ||
		data.fetchedAt < grid.endAt ||
		data.fetchedAt > now ||
		!record(data.products) ||
		Object.keys(data.products).length !== grid.products.length ||
		!bytes.equals(
			encode({ fetchedAt: data.fetchedAt, products: data.products }),
		)
	)
		throw new Error("INPUT");
	const manifest = holdoutManifest(bytes, data.fetchedAt);
	if (!proof.equals(encode(manifest))) throw new Error("INPUT");
	const candles: Record<string, readonly Candle[]> = {};
	for (const product of grid.products)
		candles[product] = validateSnapshot(product, data.products[product]);
	const run = preparePortfolioInput(Object.freeze(candles), manifest.sha256);
	if (run.configHash !== BREAKOUT_CONFIGS.A0_5M_LIVE) throw new Error("INPUT");
	return run;
}
