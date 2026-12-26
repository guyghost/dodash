import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = import.meta.dirname;
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
const base =
	"node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9";
const scripts = resolve(dir, "../../scripts");
const worker = "paper-stop-market-clock-worker",
	verifier = "paper-stop-market-relay-engine";

// Keep the day worker, fork and verifier on distinct URLs even if esbuild
// moves their code into a shared chunk. Neither older replay CLI is an entry.
function setup(b, checkpoint) {
	b.onResolve({ filter: /^clock:engine$/ }, () => ({
		path: "engine",
		namespace: "clock",
	}));
	b.onLoad({ filter: /.*/, namespace: "clock" }, () => ({
		resolveDir: scripts,
		contents: `
 export {computeMarketWindow} from './paper-stop-market-window-engine.mjs';
 export {windowCandles} from './paper-stop-market-window-fixture.mjs';
 export {clockCandidateJob} from './paper-stop-market-clock-job.mjs';
 export {T} from './paper-stop-market-relay-fixture.mjs';
 ${
		checkpoint
			? `export {runInjectedCheckpointMarketClock} from './paper-stop-market-clock-runner.mjs';
 export {clockSimulation} from './paper-stop-market-clock-injected.mjs';`
			: `export {runInjectedMarketClock} from './paper-stop-market-clock-runner.mjs';`
 }
 `,
	}));
	b.onLoad({ filter: /paper-stop-shadow-book\.mjs$/ }, ({ path }) => {
		if (path !== resolve(scripts, "paper-stop-shadow-book.mjs"))
			throw Error("UNKNOWN_LOADER");
		return {
			resolveDir: dir,
			contents: `import {stepPaperAbcBook} from '../../../../packages/backtest/scripts/abc-book.ts';
 import {enduranceIndicators} from '../abc-endurance/indicators.ts';
 export async function loadShadowEngine(){return {stepPaperAbcBook,enduranceIndicators}}`,
		};
	});
	b.onLoad(
		{ filter: /paper-stop-(day|market-(replay|window|relay))-engine\.mjs$/ },
		async ({ path }) => {
			const name = basename(path);
			if (path !== resolve(scripts, name)) throw Error("UNKNOWN_MODULE");
			const entry = name === "paper-stop-day-engine.mjs" ? "engine.mjs" : name;
			const source = await readFile(path, "utf8");
			return {
				contents: source.replaceAll(
					"import.meta.url",
					`new URL('./${entry}',import.meta.url).href`,
				),
			};
		},
	);
}
// Only the remote writer adds the checkpoint image's bounded entry point.
export const checkpointClockFiles = () => bundle(true);
async function bundle(checkpoint = false) {
	const child = "paper-stop-market-clock-checkpoint-child";
	const entryPoints = {
		server: checkpoint
			? "clock-cloud-server-checkpoint.mjs"
			: "clock-cloud-server.mjs",
		engine: "clock:engine",
		[worker]: `../../scripts/${worker}.mjs`,
		[verifier]: `../../scripts/${verifier}.mjs`,
	};
	if (checkpoint) entryPoints[child] = `../../scripts/${child}.mjs`;
	const { outputFiles, metafile } = await build({
		absWorkingDir: dir,
		bundle: true,
		write: false,
		metafile: true,
		splitting: true,
		format: "esm",
		platform: "node",
		target: "node22.23.3",
		outdir: "out",
		outExtension: { ".js": ".mjs" },
		legalComments: "none",
		entryPoints,
		banner: {
			js: `import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);`,
		},
		plugins: [{ name: "static-clock", setup: (b) => setup(b, checkpoint) }],
	});
	const names = new Set(Object.keys(entryPoints).map((n) => `${n}.mjs`));
	for (const [name, out] of Object.entries(metafile.outputs)) {
		if (
			!names.has(basename(name)) &&
			!/^[\w-]+-[A-Z0-9]{8}\.mjs$/.test(basename(name))
		)
			throw Error("UNEXPECTED_FILE");
		if (
			out.imports.some((i) =>
				i.external
					? !isBuiltin(i.path)
					: !Object.hasOwn(metafile.outputs, i.path),
			)
		)
			throw Error("UNEXPECTED_IMPORT");
	}
	return outputFiles.map((file) => [basename(file.path), file.contents]);
}
export async function createClockCloudImage(destination) {
	if (!destination) throw Error("NEW_DIRECTORY_REQUIRED");
	const files = await bundle();
	const modules = files
		.map(([name]) => name)
		.sort()
		.join(" ");
	const recipe = `FROM ${base}
WORKDIR /app
COPY --chmod=0444 ${modules} ./
USER node
EXPOSE 8080
ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]
`;
	await mkdir(destination, { mode: 0o700 });
	for (const [name, bytes] of [...files, ["Dockerfile", recipe]])
		await writeFile(resolve(destination, name), bytes, {
			flag: "wx",
			mode: 0o644,
		});
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 3) throw Error("NEW_DIRECTORY_REQUIRED");
	await createClockCloudImage(process.argv[2]);
}
