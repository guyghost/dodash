import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Use the pinned workspace bundler, never an install in the image.
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
const dir = import.meta.dirname;
async function bundle(options) {
	const { outputFiles, metafile } = await build({
		absWorkingDir: dir,
		bundle: true,
		write: false,
		metafile: true,
		format: "esm",
		platform: "node",
		target: "node22.23.3",
		...options,
	});
	const imports = Object.values(metafile.outputs).flatMap((out) => out.imports);
	if (
		outputFiles.length !== 1 ||
		imports.some(({ path }) => !isBuiltin(path) && path !== "./engine.mjs")
	)
		throw Error("UNEXPECTED_IMPORT");
	return outputFiles[0].contents;
}

// Keep the worker's import.meta.url separate from the HTTP entrypoint: the
// worker starts the economic module again and must never start a second server.
export function bundleEngine(restore = false) {
	const reconciliation =
		restore === "reconcile"
			? `
 export {advanceReconciliation} from './reconcile-step.mjs';
 export {settleReconciliation} from './reconcile-settlement.mjs';`
			: "";
	return bundle({
		stdin: {
			resolveDir: dir,
			contents: `export {${restore ? "computeRestoreStep" : "createCollectorEngine"}} from '../../scripts/paper-stop-collector-engine.mjs';
 export {syntheticCollectorResponses} from '../../scripts/paper-stop-collector-fixture.mjs';${reconciliation}`,
		},
		banner: {
			js: `import {createRequire} from 'node:module';const require=createRequire(import.meta.url);`,
		},
		plugins: [
			{
				name: "static-shadow-loader",
				setup(b) {
					b.onLoad({ filter: /paper-stop-shadow-book\.mjs$/ }, ({ path }) => {
						if (
							path !== resolve(dir, "../../scripts/paper-stop-shadow-book.mjs")
						)
							throw Error("UNKNOWN_LOADER");
						// Same two functions as loadShadowEngine; resolve .js → .ts at build time.
						return {
							resolveDir: dir,
							contents: `import {stepPaperAbcBook} from '../../../../packages/backtest/scripts/abc-book.ts';
 import {enduranceIndicators} from '../abc-endurance/indicators.ts';
 export async function loadShadowEngine(){return {stepPaperAbcBook,enduranceIndicators}}`,
						};
					});
				},
			},
		],
	});
}

function bundleProbe(restore) {
	const reconcile = restore === "reconcile";
	const allowed = [
		"../../scripts/paper-stop-collector-engine.mjs",
		"../../scripts/paper-stop-collector-fixture.mjs",
	];
	if (reconcile)
		allowed.push("./reconcile-settlement.mjs", "./reconcile-step.mjs");
	return bundle({
		entryPoints: [
			reconcile
				? "reconcile-server.mjs"
				: restore
					? "restore.mjs"
					: "probe.mjs",
		],
		plugins: [
			{
				name: "probe-imports",
				setup(b) {
					b.onResolve({ filter: /.*/ }, ({ path, kind }) => {
						if (kind === "entry-point" || isBuiltin(path)) return;
						if (!allowed.includes(path)) throw Error("UNEXPECTED_PROBE_IMPORT");
						return { path: "./engine.mjs", external: true };
					});
				},
			},
		],
	});
}

export async function createImageContext(destination, restore = false) {
	if (!destination) throw Error("NEW_DIRECTORY_REQUIRED");
	const [engine, probe, recipe] = await Promise.all([
		bundleEngine(restore),
		bundleProbe(restore),
		readFile(resolve(dir, "Dockerfile")),
	]);
	// Never accept a pre-populated context, even when it contains hidden files.
	await mkdir(destination, { mode: 0o700 });
	for (const [name, data] of [
		["Dockerfile", recipe],
		["engine.mjs", engine],
		["probe.mjs", probe],
	])
		await writeFile(resolve(destination, name), data, {
			flag: "wx",
			mode: 0o644,
		});
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const restore =
		process.argv.length === 4 && process.argv[3] === "--reconcile"
			? "reconcile"
			: process.argv.length === 4 && process.argv[3] === "--restore";
	if (!restore && process.argv.length !== 3)
		throw Error("NEW_DIRECTORY_REQUIRED");
	await createImageContext(process.argv[2], restore);
}
