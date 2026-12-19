/** bun --no-env-file packages/backtest/scripts/export-holdout.ts ABC|BREAKOUT <enveloppe.jsonl> <nouveau-dossier> */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { PaperHoldoutStudy } from "@dodash/models";
import { loadAbcHoldoutInput } from "./abc-holdout-input.js";
import { loadHoldoutInput } from "./breakout-holdout-input.js";
import { newArchiveDirectory, writeArchive } from "./holdout-archive.js";
import { unpackEnvelope } from "./holdout-cloud.js";
import { proofFor } from "./holdout-proof.js";

export async function exportHoldout(
	study: PaperHoldoutStudy,
	source: string,
	directory: string,
) {
	const now = Date.now();
	proofFor(study, false).requireClosedWindow(now);
	const { format, data, manifest, sha256 } = unpackEnvelope(
		study,
		await readFile(source),
		now,
		false,
	);
	const out = await newArchiveDirectory(directory);
	await writeArchive(out, format, data, manifest);
	const run = await (study === "ABC" ? loadAbcHoldoutInput : loadHoldoutInput)(
		out,
	);
	if (run.datasetHash !== sha256) throw new Error("INPUT");
	return sha256;
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const [study, source, directory] = process.argv.slice(2);
	try {
		if (
			process.argv.length !== 5 ||
			(study !== "ABC" && study !== "BREAKOUT") ||
			!source?.trim() ||
			!directory?.trim()
		)
			throw new Error("INPUT");
		const sha256 = await exportHoldout(study, source, directory);
		console.log(JSON.stringify({ study, code: "COMPLETE", sha256 }));
	} catch {
		console.error("FAILED");
		process.exitCode = 1;
	}
}
