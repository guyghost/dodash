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
	if (fixture === "race")
		return buildOwner("early-race-workerd-fixture.mjs", fixture);
	const entry =
		fixture === "pair"
			? "early-pair-owner-fixture.mjs"
			: fixture
				? "early-workerd-fixture.mjs"
				: "early.mjs";
	return buildOwner(entry, fixture);
}
export function earlyNativeBundle() {
	return buildOwner("x64.mjs", false);
}
async function buildOwner(entry, fixture) {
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
					if (entry === "x64.mjs") {
						// No branded admission can exist here. Deny the other journal origin.
						b.onResolve(
							{ filter: /^\.\/early-admission\.mjs$/ },
							({ importer }) => {
								assert.equal(importer, resolve(dir, "early-journal.mjs"));
								return { path: "deny", namespace: "closed" };
							},
						);
						b.onLoad({ filter: /^deny$/, namespace: "closed" }, () => ({
							contents: `export function isEarlyBinding(){return false} export function consumeEarlyGenesis(){throw Error("BLOCKED")}`,
						}));
					}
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
			/(?:early|autonomous)-(?:handoff|verifier)|admission-fixture|signed-journal\.mjs|\.test\.|server\.mjs|oracle\.json|worker_threads|day-engine|early-journal-disabled|early-linux/,
		);
	const code = outputFiles[0].text;
	if (entry === "x64.mjs") {
		assert.deepEqual(out.exports.sort(), [
			"AutonomousOwner",
			"EarlyService",
			"default",
		]);
		for (const required of [
			"early-worker.mjs",
			"early-closure.mjs",
			"early-pulse.mjs",
			"early-qualification.mjs",
			"early-container.mjs",
			"x64-witness.mjs",
		])
			assert.ok(paths.includes(required), required);
		for (const path of paths)
			assert.doesNotMatch(
				path,
				/early-.*fixture|early-(?:dispatch|authority|pilot|egress|mailbox|supervisor)/,
			);
		assert.ok(paths.includes("closed:deny"));
		assert.doesNotMatch(
			code,
			/createEarlyAdmission|createEarlyAuthority|(?<!journal)\.arm\(/,
		);
	} else if (!fixture) {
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
