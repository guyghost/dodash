import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { encode, type proofFor } from "./holdout-proof.js";
import { type ParityRun, preparePortfolioInput } from "./parity-input.js";

export { encode, endpoint, SourceUnavailable } from "./holdout-proof.js";
export class CaptureConflict extends Error {}

type Proof = ReturnType<typeof proofFor>;

export async function newArchiveDirectory(directory: string) {
	const target = resolve(directory);
	const parent = await realpath(dirname(target));
	if (parent.split(sep).some((part) => part.startsWith("evidence-paper-")))
		throw new Error("INPUT");
	const out = join(parent, basename(target));
	const existing = await lstat(out).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (existing) throw new CaptureConflict("EXISTS");
	return out;
}

export async function writeArchive(
	out: string,
	{ dataFile, manifestFile }: Proof,
	data: Buffer,
	manifest: Buffer,
) {
	// Création exclusive même en cas de captures concurrentes ; manifeste en dernier.
	await mkdir(out).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "EEXIST") throw new CaptureConflict("EXISTS");
		throw error;
	});
	await writeFile(join(out, dataFile), data, { flag: "wx" });
	await writeFile(join(out, manifestFile), manifest, { flag: "wx" });
}

export function createHoldoutArchive(format: Proof) {
	const {
		dataFile,
		manifestFile,
		referenceHash,
		requireClosedWindow,
		validateSnapshot,
		holdoutManifest,
	} = format;
	async function captureHoldout(
		directory: string,
		fetcher: typeof fetch,
		beforeRequest?: () => void,
	) {
		const fetchedAt = Date.now();
		requireClosedWindow(fetchedAt);
		const out = await newArchiveDirectory(directory);
		const { data, proof } = await format.collect(
			fetchedAt,
			fetcher,
			beforeRequest,
		);
		await writeArchive(out, format, data, encode(proof));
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
		const { candles, sha256 } = format.verify(bytes, proof, now);
		const run = preparePortfolioInput(candles, sha256);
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
