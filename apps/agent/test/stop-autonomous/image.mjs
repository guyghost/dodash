import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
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
const child = "paper-stop-autonomous-engine-worker";
const pool = "paper-stop-autonomous-engine-tau";

// Resolve the same single-import override as the native IPC worker at build
// time. Keep Tau as its own entry: new Worker(import.meta.url) must execute
// only the indicator thread, never the child IPC or HTTP main module.
function setup(b) {
	// Qualification and network controls belong outside the native child.
	// The barrel is also loaded via require(), where tree shaking alone cannot
	// remove the XState initializer. Keep the pinned native graph unchanged.
	b.onLoad({ filter: /\/models\/dist\/index\.js$/ }, async ({ path }) => {
		if (path !== resolve(dir, "../../../../models/dist/index.js")) return;
		const source = await readFile(path, "utf8");
		return {
			contents: source.replace(
				/^export \* from "\.\/paper-stop-autonomous-(?:qualification|link|shared|signed|network(?:-budget)?)(?:\.machine)?\.js";$/gm,
				"",
			),
		};
	});
	// The pure model barrel also re-exports a historical fixture. Only include
	// modules whose exports are actually consumed by the native calculation.
	b.onResolve({ filter: /^\.\/.*\.js$/ }, ({ importer, path, resolveDir }) => {
		if (importer === resolve(dir, "../../../../models/dist/index.js"))
			return { path: resolve(resolveDir, path), sideEffects: false };
	});
	b.onResolve({ filter: /^@dodash\/indicators-prolog$/ }, ({ importer }) => {
		if (
			importer ===
			resolve(dir, "../../../../packages/backtest/src/autonomous-replay.ts")
		)
			return { path: `./${pool}.mjs`, external: true };
	});
	b.onLoad({ filter: /paper-stop-shadow-book\.mjs$/ }, ({ path }) => {
		if (path !== resolve(scripts, "paper-stop-shadow-book.mjs"))
			throw Error("INVALID_IMAGE");
		return { contents: "export async function loadShadowEngine() {}" };
	});
	b.onLoad(
		{ filter: /paper-stop-autonomous-engine-worker\.mjs$/ },
		async ({ path }) => {
			if (path !== resolve(scripts, `${child}.mjs`))
				throw Error("INVALID_IMAGE");
			const source = await readFile(path, "utf8");
			const start = source.indexOf("const source = new URL("),
				end = source.indexOf("const { createAutonomousAbcSession }");
			if (
				start < 0 ||
				end <= start ||
				!source
					.slice(start, end)
					.includes('name === "@dodash/indicators-prolog"')
			)
				throw Error("INVALID_IMAGE");
			return {
				contents:
					source
						.slice(0, start)
						.replace('import { registerHooks } from "node:module";', "") +
					source.slice(end),
			};
		},
	);
}

export async function createAutonomousImage(destination) {
	if (!destination) throw Error("NEW_DIRECTORY_REQUIRED");
	const { outputFiles, metafile } = await build({
		absWorkingDir: dir,
		bundle: true,
		write: false,
		metafile: true,
		format: "esm",
		platform: "node",
		target: "node22.23.3",
		outdir: "out",
		outExtension: { ".js": ".mjs" },
		legalComments: "none",
		minifyWhitespace: true,
		entryPoints: {
			server: "server.mjs",
			[child]: `../../scripts/${child}.mjs`,
			[pool]: `../../scripts/${pool}.mjs`,
		},
		banner: {
			js: `import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);`,
		},
		plugins: [{ name: "native-paper-c", setup }],
	});
	const files = outputFiles.map((file) => [basename(file.path), file.contents]);
	const modules = files
		.map(([name]) => name)
		.sort()
		.join(" ");
	if (
		modules !== `${pool}.mjs ${child}.mjs server.mjs` ||
		!metafile.outputs[`out/${child}.mjs`].imports.some(
			(i) => i.path === `./${pool}.mjs`,
		)
	)
		throw Error("INVALID_IMAGE");
	for (const out of Object.values(metafile.outputs)) {
		if (
			out.imports.some(
				(i) => !isBuiltin(i.path) && i.path !== `./${pool}.mjs`,
			) ||
			Object.keys(out.inputs).some((path) =>
				/fixture|\.test\.|oracle\.json/.test(path),
			)
		)
			throw Error("INVALID_IMAGE");
	}
	const recipe = `FROM ${base}
WORKDIR /app
COPY --chmod=0444 ${modules} ./
USER node
EXPOSE 8080
ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]
`;
	await mkdir(destination, { mode: 0o700 });
	for (const [name, bytes] of [...files, ["Dockerfile", recipe]]) {
		const path = resolve(destination, name);
		await writeFile(path, bytes, { flag: "wx", mode: 0o644 });
		await utimes(path, 0, 0);
	}
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	if (process.argv.length !== 3 || process.argv[2].startsWith("-"))
		throw Error("NEW_DIRECTORY_REQUIRED");
	await createAutonomousImage(process.argv[2]);
}
