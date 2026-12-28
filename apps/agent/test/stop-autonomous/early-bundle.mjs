// Precompute the immutable synthetic tape outside the Worker. Only the dayBatches
// import of the existing synthetic source is replaced, never a market reader.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { dayBatches } from "../../scripts/paper-stop-day-engine.mjs";

const dir = import.meta.dirname;
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
export async function earlyBundle(fixture = false) {
	const entry =
		fixture === "pair"
			? "early-pair-owner-fixture.mjs"
			: fixture
				? "early-workerd-fixture.mjs"
				: "early.mjs";
	const { metafile, outputFiles } = await build({
		absWorkingDir: dir,
		entryPoints: [entry],
		conditions: ["early"],
		format: "esm",
		target: "es2022",
		bundle: true,
		metafile: true,
		write: false,
		external: ["node:*", "cloudflare:workers"],
		plugins: [
			{
				name: "early-tape",
				setup(b) {
					b.onResolve(
						{ filter: /^\.\/.*\.js$/ },
						({ importer, path, resolveDir }) => {
							if (importer === resolve(dir, "../../../../models/dist/index.js"))
								return { path: resolve(resolveDir, path), sideEffects: false };
						},
					);
					b.onResolve(
						{ filter: /^\.\/paper-stop-day-engine\.mjs$/ },
						({ importer }) => {
							assert.equal(
								importer,
								resolve(dir, "../../scripts/paper-stop-autonomous-fixture.mjs"),
							);
							return { path: "tape", namespace: "synthetic" };
						},
					);
					b.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
						contents: `export function dayBatches(){return ${JSON.stringify(dayBatches())}}`,
					}));
				},
			},
		],
	});
	const [out] = Object.values(metafile.outputs);
	assert.equal(outputFiles.length, 1);
	assert.deepEqual([...new Set(out.imports.map((i) => i.path))].sort(), [
		"cloudflare:workers",
		"node:crypto",
		"node:util",
	]);
	const paths = Object.entries(out.inputs)
		.filter(([, i]) => i.bytesInOutput)
		.map(([p]) => p);
	assert.ok(
		paths.includes("synthetic:tape") && paths.includes("early-journal.mjs"),
	);
	for (const path of paths)
		assert.doesNotMatch(
			path,
			/admission-fixture|signed-journal\.mjs|\.test\.|server\.mjs|oracle\.json|worker_threads|day-engine|early-journal-disabled|early-linux/,
		);
	const code = outputFiles[0].text;
	if (!fixture) {
		for (const path of [
			"early-dispatch.mjs",
			"early-authority.mjs",
			"early-pilot.mjs",
			"early-egress.mjs",
		])
			assert.ok(paths.includes(path));
		for (const path of paths)
			assert.doesNotMatch(
				path,
				/early-.*fixture|early-mailbox|early-supervisor/,
			);
		assert.doesNotMatch(
			code,
			/\bCOMPUTE\b|earlyDossier|generateKey|\.sign\(|http:\/\/local|\bprocess\.env/,
		);
		assert.equal(
			code.match(/globalThis\.fetch\(autonomousMarketUrl,/g)?.length,
			1,
		);
		assert.equal(code.match(/port\.fetch\(/g)?.length, 2);
	}
	return code;
}
