// Local build only. A deployment has one constant role, not a role dispatcher.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { verifierProfile } from "./early-verifier-profiles.mjs";

const dir = import.meta.dirname;
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
const port = "early-verifier-port.mjs";
const dist = "../../../../models/dist/";
const model = `${dist}paper-stop-autonomous-verifier.js`;
// Include the shared STOP_DAY calendar and policy constants, never the
// admission runtime, a fixture, the model barrel or another Worker entry.
const dependencies = [
	"abc-holdout.json",
	"abc-holdout.js",
	"abc-continuous.js",
	"abc-pilot.js",
	"breakout-holdout.js",
	"abc-experiment.calendar.js",
	"stop-campaign.js",
	"stop-day.js",
	"stop-autonomous-early.js",
	"stop-autonomous-admission.js",
	"stop-autonomous-egress.js",
	"stop-autonomous-network-budget.js",
	"stop-autonomous-release.js",
	"stop-autonomous-verifier.js",
].map((name) => `${dist}paper-${name}`);

function checkVerifierCode(code, role) {
	// Permit HTTP denial methods, not a fetch capability elsewhere in the graph.
	assert.doesNotMatch(
		code.replace(/\bfetch\(\)\s*\{/g, "{"),
		/\b(?:fetch|WebSocket|DurableObject|caches|scheduled|importScripts|eval|require|process|console)\b|\bimport\s*\(|\.(?:storage|env|sign|generateKey)\b|node:|https?:\/\/|PRIVATE_VERIFIED|verifyHandoffRole/,
		"BUILD_MISMATCH",
	);
	assert.ok(
		code.includes(`createVerifierService(WorkerEntrypoint, "${role}")`) &&
			code.includes('"NOT_AUTHORIZED"'),
		"BUILD_MISMATCH",
	);
}

// Reproduce Wrangler 4.173.1's second pass from the reviewed in-memory input,
// never importing or executing a staged file. Reject even inert code changes on
// a later read in a fresh process. Only the JS output is actually staged.
export async function verifierModule(mode, bundle) {
	const { outputFiles } = await build({
		stdin: { sourcefile: `${mode}.mjs`, contents: bundle },
		outfile: `${mode}.js`,
		format: "esm",
		target: "es2024",
		keepNames: true,
		sourcemap: true,
		bundle: true,
		write: false,
		external: ["cloudflare:workers"],
	});
	return outputFiles.find((file) => file.path.endsWith(".js")).text;
}

export async function verifierBundle(role) {
	const { mode } = verifierProfile(role);
	const sourcefile = `${mode}.mjs`;
	const { metafile, outputFiles } = await build({
		absWorkingDir: dir,
		stdin: {
			sourcefile,
			resolveDir: dir,
			contents: `import { WorkerEntrypoint } from "cloudflare:workers";
import { createVerifierService } from "./${port}";
export const VerifierService = createVerifierService(WorkerEntrypoint, ${JSON.stringify(role)});
export default { fetch() { return new Response(null, {status:403}); } };`,
		},
		format: "esm",
		target: "es2022",
		bundle: true,
		metafile: true,
		write: false,
		legalComments: "none",
		external: ["cloudflare:workers"],
		plugins: [
			{
				name: "standalone-verifier",
				setup(b) {
					b.onResolve({ filter: /^\.\/.*\.js$/ }, ({ resolveDir, path }) => {
						assert.equal(resolveDir, resolve(dir, dist));
						return { path: resolve(resolveDir, path), sideEffects: false };
					});
					b.onResolve({ filter: /^@dodash\/models$/ }, ({ importer }) => {
						assert.equal(importer, resolve(dir, port));
						return { path: resolve(dir, model) };
					});
				},
			},
		],
	});
	assert.equal(outputFiles.length, 1);
	const [out] = Object.values(metafile.outputs);
	assert.deepEqual(out.exports.sort(), ["VerifierService", "default"]);
	assert.deepEqual(
		out.imports.map((i) => [i.kind, i.path]),
		[["import-statement", "cloudflare:workers"]],
	);
	assert.deepEqual(
		Object.keys(out.inputs).sort(),
		[sourcefile, port, ...dependencies].sort(),
	);
	for (const path of Object.keys(metafile.inputs)) {
		if (path === port || path === sourcefile) continue;
		assert.match(
			path,
			/^\.\.\/\.\.\/\.\.\/\.\.\/models\/dist\/[a-z0-9.-]+\.(?:js|json)$/,
		);
		assert.doesNotMatch(
			path,
			/\.test\.|fixture|handoff|\.machine\.|\/index\.js$/,
		);
	}
	const code = outputFiles[0].text;
	checkVerifierCode(code, role);
	return code;
}
