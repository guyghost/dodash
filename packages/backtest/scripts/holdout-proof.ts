import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { type Candle, validateMarketDataIntegrity } from "@dodash/domain";
import {
	ABC_HOLDOUT,
	ABC_PROTOCOL,
	BREAKOUT_CONFIGS,
	BREAKOUT_HOLDOUT,
	type PaperHoldoutStudy,
	resolvePaperHoldoutSchedule,
} from "@dodash/models";

export const endpoint = "https://api.hyperliquid.xyz/info";
export const encode = (value: unknown) =>
	Buffer.from(`${JSON.stringify(value)}\n`);

// Frontières explicites pour le planificateur : jamais de décision sur le texte d’une erreur.
export class SourceUnavailable extends Error {}

export function isAutomaticWindow(study: PaperHoldoutStudy, now: number) {
	return (
		resolvePaperHoldoutSchedule({
			study,
			now,
			control: { state: "WAITING", sha256: null },
			archive: { type: "ARCHIVE_ABSENT" },
		}) === "CAPTURE"
	);
}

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
function createProof<T extends Readonly<Record<string, string>>>({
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
	simulation: boolean;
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

	function holdoutManifest(bytes: Uint8Array, fetchedAt: number) {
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

	async function collect(
		fetchedAt: number,
		fetcher: typeof fetch,
		beforeRequest?: () => void,
	) {
		requireClosedWindow(fetchedAt);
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
		return { data, proof };
	}

	function verify(bytes: Uint8Array, proof: Uint8Array, now: number) {
		requireClosedWindow(now);
		let data: unknown;
		try {
			data = JSON.parse(new TextDecoder().decode(bytes));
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
			Buffer.compare(
				bytes,
				encode({
					fetchedAt: data.fetchedAt,
					products: data.products,
					...marker,
				}),
			) !== 0
		)
			throw new Error("INPUT");
		const manifest = holdoutManifest(bytes, data.fetchedAt);
		if (Buffer.compare(proof, encode(manifest)) !== 0) throw new Error("INPUT");
		const candles: Record<string, readonly Candle[]> = {};
		for (const product of grid.products)
			candles[product] = validateSnapshot(product, data.products[product]);
		return {
			candles: Object.freeze(candles),
			fetchedAt: data.fetchedAt,
			sha256: manifest.sha256,
		};
	}
	return Object.freeze({
		grid,
		dataFile,
		manifestFile,
		referenceHash,
		requireClosedWindow,
		validateSnapshot,
		holdoutManifest,
		collect,
		verify,
	});
}

const { A, B, C } = ABC_PROTOCOL.arms;
const abcHashes = Object.freeze({
	A: A.configHash,
	B: B.configHash,
	C: C.configHash,
});
export function proofFor(study: PaperHoldoutStudy, simulation: boolean) {
	if (typeof simulation !== "boolean") throw new Error("INPUT");
	switch (study) {
		case "ABC":
			return createProof({
				protocol: ABC_PROTOCOL.protocol,
				grid: ABC_HOLDOUT,
				dataFile: "abc-holdout-5m.json",
				manifestFile: "abc-holdout-manifest.json",
				configHashes: abcHashes,
				referenceHash: A.configHash,
				parameters: ABC_PROTOCOL,
				simulation,
			});
		case "BREAKOUT":
			return createProof({
				protocol: "P1.1b",
				grid: BREAKOUT_HOLDOUT,
				dataFile: "holdout-5m.json",
				manifestFile: "holdout-manifest.json",
				configHashes: BREAKOUT_CONFIGS,
				referenceHash: BREAKOUT_CONFIGS.A0_5M_LIVE,
				simulation,
			});
		default:
			throw new Error("INPUT");
	}
}
