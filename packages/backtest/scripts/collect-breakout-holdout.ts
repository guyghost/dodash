/** Capture manuelle uniquement : bun packages/backtest/scripts/collect-breakout-holdout.ts <nouveau-dossier> */
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { BREAKOUT_HOLDOUT as grid } from "@dodash/models";
import {
	dataFile,
	encode,
	endpoint,
	holdoutManifest,
	manifestFile,
	requireClosedWindow,
	validateSnapshot,
} from "./breakout-holdout-input.js";

export async function captureHoldout(directory: string, fetcher: typeof fetch) {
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
	if (existing) throw new Error("EXISTS");
	const products: Record<string, unknown> = {};
	for (const product of grid.products) {
		const req = {
			coin: product.split("-")[0],
			interval: "5m",
			startTime: grid.archiveStart,
			endTime: grid.endAt - 1,
		};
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
		if (!response.ok) throw new Error("HTTP");
		const raw: unknown = await response.json();
		validateSnapshot(product, raw);
		products[product] = raw;
	}
	const data = encode({ fetchedAt, products });
	const proof = holdoutManifest(data, fetchedAt);
	// Création exclusive même en cas de captures concurrentes ; manifeste en dernier.
	await mkdir(out);
	await writeFile(join(out, dataFile), data, { flag: "wx" });
	await writeFile(join(out, manifestFile), encode(proof), { flag: "wx" });
	return proof;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	if (process.argv.length !== 3 || !process.argv[2]?.trim())
		throw new Error("INPUT");
	if (Date.now() < grid.endAt) console.log("P1.1b WAITING");
	else console.log(await captureHoldout(process.argv[2], fetch));
}
