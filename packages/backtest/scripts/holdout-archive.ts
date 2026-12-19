import { createHash } from "node:crypto";
import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { type Candle, validateMarketDataIntegrity } from "@dodash/domain";
import { type ParityRun, preparePortfolioInput } from "./parity-input.js";

export const endpoint = "https://api.hyperliquid.xyz/info";
export const encode = (value: unknown) =>
	Buffer.from(`${JSON.stringify(value)}\n`);

// Frontières explicites pour le planificateur : jamais de décision sur le texte d’une erreur.
export class CaptureConflict extends Error {}
export class SourceUnavailable extends Error {}

type Grid = Readonly<{
	startAt: number;
	endAt: number;
	archiveStart: number;
	intervalMs: number;
	warmup: number;
	count: number;
	products: readonly string[];
}>;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decimal(value: unknown): number {
	if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))
		throw new Error("INPUT");
	return Number(value);
}

/** Les points d’entrée lient le protocole une fois ; ni l’archive ni la CLI ne le choisissent. */
export function createHoldoutArchive<
	T extends Readonly<Record<string, string>>,
>({
	protocol,
	grid,
	dataFile,
	manifestFile,
	configHashes,
	referenceHash,
	parameters,
	simulation,
}: {
	protocol: string;
	grid: Grid;
	dataFile: string;
	manifestFile: string;
	configHashes: T;
	referenceHash: string;
	parameters?: object;
	simulation?: true;
}) {
	const marker = simulation ? { simulation } : {};
	function requireClosedWindow(now: number) {
		if (!Number.isSafeInteger(now)) throw new Error("INPUT");
		if (now < grid.endAt) throw new Error("WAITING");
	}

	// Ne jamais trier, décaler ou tronquer une réponse tardive pour remplir la grille.
	function validateSnapshot(product: string, raw: unknown): readonly Candle[] {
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

	function holdoutManifest(bytes: Buffer, fetchedAt: number) {
		return {
			protocol,
			source: "hyperliquid",
			endpoint,
			interval: "5m",
			grid,
			fetchedAt,
			file: dataFile,
			sha256: createHash("sha256").update(bytes).digest("hex"),
			configHashes,
			...(parameters ? { parameters } : {}),
			...marker,
		};
	}

	async function captureHoldout(
		directory: string,
		fetcher: typeof fetch,
		beforeRequest?: () => void,
	) {
		const fetchedAt = Date.now();
		requireClosedWindow(fetchedAt);
		const target = resolve(directory);
		const parent = await realpath(dirname(target));
		if (parent.split(sep).some((part) => part.startsWith("evidence-paper-")))
			throw new Error("INPUT");
		const out = join(parent, basename(target));
		const existing = await lstat(out).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (existing) throw new CaptureConflict("EXISTS");
		const products: Record<string, unknown> = {};
		for (const product of grid.products) {
			const req = {
				coin: product.split("-")[0],
				interval: "5m",
				startTime: grid.archiveStart,
				endTime: grid.endAt - 1,
			};
			beforeRequest?.();
			try {
				const response = await fetcher(endpoint, {
					method: "POST",
					redirect: "error",
					credentials: "omit",
					headers: {
						"content-type": "application/json",
						"user-agent": "dodash-research/0.1 (read-only holdout)",
					},
					body: JSON.stringify({ type: "candleSnapshot", req }),
					signal: AbortSignal.timeout(20_000),
				});
				if (!response.ok) throw new SourceUnavailable("HTTP");
				const raw: unknown = await response.json();
				validateSnapshot(product, raw);
				products[product] = raw;
			} catch (error) {
				if (error instanceof SourceUnavailable) throw error;
				throw new SourceUnavailable("INPUT");
			}
		}
		const data = encode({ fetchedAt, products, ...marker });
		const proof = holdoutManifest(data, fetchedAt);
		// Création exclusive même en cas de captures concurrentes ; manifeste en dernier.
		await mkdir(out).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "EEXIST") throw new CaptureConflict("EXISTS");
			throw error;
		});
		await writeFile(join(out, dataFile), data, { flag: "wx" });
		await writeFile(join(out, manifestFile), encode(proof), { flag: "wx" });
		return proof;
	}

	/** Lecture hors ligne : horloge locale, deux fichiers dédiés, aucune donnée P0. */
	async function loadHoldoutInput(directory: string): Promise<ParityRun> {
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
				encode({
					fetchedAt: data.fetchedAt,
					products: data.products,
					...marker,
				}),
			)
		)
			throw new Error("INPUT");
		const manifest = holdoutManifest(bytes, data.fetchedAt);
		if (!proof.equals(encode(manifest))) throw new Error("INPUT");
		const candles: Record<string, readonly Candle[]> = {};
		for (const product of grid.products)
			candles[product] = validateSnapshot(product, data.products[product]);
		const run = preparePortfolioInput(Object.freeze(candles), manifest.sha256);
		if (run.configHash !== referenceHash) throw new Error("INPUT");
		return run;
	}

	return Object.freeze({
		requireClosedWindow,
		validateSnapshot,
		holdoutManifest,
		captureHoldout,
		loadHoldoutInput,
	});
}
