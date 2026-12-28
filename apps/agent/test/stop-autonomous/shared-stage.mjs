// Local dry-run only. The existing compiler supplies an isolated HOME, no
// credentials, and the zero-account placeholder unless explicitly pinned.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
	autonomousQualificationImage as image,
	validSharedProbeAt,
} from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { createAutonomousImage } from "./image.mjs";
import { autonomousImageContextHash } from "./linux.mjs";
import {
	autonomousImageReference,
	compileAutonomousProfile,
} from "./stage.mjs";

const dir = import.meta.dirname,
	name = "dodash-paper-autonomous";
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
// Permit only the probe actor and existing reader dependencies, not the
// autonomous pilot, its simulation, the container engine or host adapters.
const modelInputs = new Set(
	[
		"paper-breakout-holdout.js",
		"paper-abc-holdout.json",
		"paper-abc-holdout.js",
		"paper-abc-book-validation.js",
		"paper-abc-continuous.js",
		"paper-abc-pilot.js",
		"paper-abc-experiment.calendar.js",
		"p7-prospective-quote.js",
		"p7-prospective-pricing.js",
		"paper-stop-market.js",
		"paper-stop-depth-settlement.book.js",
		"paper-stop-market-relay.book.js",
		"paper-stop-campaign.js",
		"paper-stop-day.js",
		"paper-stop-autonomous-admission.js",
		"paper-stop-autonomous-egress.js",
		"paper-stop-autonomous-qualification.js",
		"paper-stop-autonomous-network.js",
		"paper-stop-autonomous-shared.js",
		"paper-stop-autonomous-shared.machine.js",
	].map((file) => `../../../../models/dist/${file}`),
);
function checkCode(code) {
	assert.match(code, /https:\/\/api\.hyperliquid\.xyz\/info/);
	assert.doesNotMatch(
		code,
		/\bARM\b|\bSIMULATE\b|\bCOMPUTE\b|oracle\.json|\bsetAlarm\b|\benableInternet\b|\.container\b(?!\?\.running\b)|\bgetTcpPort\b/,
	);
}
// Like the native image, drop unused exports (in particular the historical
// fixtures) of the model barrel. Never bundle Node host adapters or an oracle.
export async function sharedBundle() {
	const entry = "shared-probe.mjs";
	const { outputFiles, metafile } = await build({
		absWorkingDir: dir,
		entryPoints: [entry],
		format: "esm",
		target: "es2022",
		bundle: true,
		metafile: true,
		write: false,
		legalComments: "none",
		external: ["node:*", "cloudflare:workers"],
		plugins: [
			{
				name: "pure-models",
				setup(b) {
					b.onResolve(
						{ filter: /^\.\/.*\.js$/ },
						({ importer, path, resolveDir }) => {
							if (importer === resolve(dir, "../../../../models/dist/index.js"))
								return { path: resolve(resolveDir, path), sideEffects: false };
						},
					);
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
	assert.deepEqual([...out.exports].sort(), ["AutonomousOwner", "default"]);
	for (const [path, input] of Object.entries(out.inputs)) {
		if (!input.bytesInOutput) continue;
		assert.ok(
			path === entry ||
				path === "shared-worker.mjs" ||
				path === "../../scripts/paper-stop-autonomous-market.mjs" ||
				modelInputs.has(path) ||
				/^\.\.\/\.\.\/\.\.\/\.\.\/node_modules\/\.pnpm\/xstate@[\d.]+\/node_modules\/xstate\/dist\/[\w.-]+\.js$/.test(
					path,
				),
			path,
		);
	}
	const code = outputFiles[0].text;
	checkCode(code);
	return code;
}
async function stage(cwd, probeAt, reference) {
	await mkdir(cwd, { mode: 0o700 });
	await copyFile(
		join(dir, "shared/cloudflare.config.ts"),
		join(cwd, "cloudflare.config.ts"),
	);
	const bundle = await sharedBundle();
	await writeFile(join(cwd, "shared.mjs"), bundle, {
		flag: "wx",
		mode: 0o600,
	});
	const { code, worker, container, mainModule } =
		await compileAutonomousProfile(cwd, "shared", reference, probeAt);
	const date = new Date(probeAt),
		schedule = `${date.getUTCMinutes()} ${date.getUTCHours()} ${date.getUTCDate()} 12 *`;
	assert.deepEqual(container, {
		name,
		schedulingPolicy: "durable-object",
		images: { base: { reference } },
		ssh: { enabled: false },
	});
	assert.deepEqual(worker, {
		name,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		workersDev: false,
		previewUrls: false,
		observability: { enabled: true, headSamplingRate: 1 },
		triggers: [{ type: "scheduled", schedule }],
		env: {
			OWNER: {
				type: "durable-object",
				worker: name,
				exportName: "AutonomousOwner",
			},
			VERSION: { type: "version-metadata" },
			IMAGE: { type: "json", value: image },
			PROBE_AT: { type: "json", value: probeAt },
		},
		exports: {
			AutonomousOwner: {
				type: "durable-object",
				storage: "sqlite",
				container: name,
			},
		},
		manifest: {
			type: "complete",
			mainModule,
			modules: {
				[mainModule]: { type: "esm" },
				[`${mainModule}.map`]: { type: "sourcemap" },
			},
		},
	});
	// Enabling the supervisor log also emits a source map. Only the single
	// prebundled module may appear, never a private path or host source.
	const map = await readFile(
		join(
			cwd,
			".cloudflare/output/v1/workers/default/bundle",
			`${mainModule}.map`,
		),
		"utf8",
	);
	const { sources, sourcesContent } = JSON.parse(map);
	assert.deepEqual(sources, ["../../../../../../shared.mjs"]);
	assert.deepEqual(sourcesContent, [bundle]);
	checkCode(code);
	return {
		codeHash: hash("sha256", code, "hex"),
		mapHash: hash("sha256", map, "hex"),
		configHash: digest([worker, container]),
		bytes: Buffer.byteLength(code),
		schedule,
		image,
		probeAt,
	};
}
export async function buildSharedStage(parent, probeAt, pinned) {
	if (!validSharedProbeAt(probeAt)) throw Error("INVALID_PROBE_TIME");
	const reference = autonomousImageReference(image, pinned);
	await mkdir(parent, { mode: 0o700 });
	// Refuse any native drift from the P2.1z2 release, even a new unused
	// barrel export. This only regenerates files, not a Docker image.
	const context = join(parent, "context");
	await createAutonomousImage(context);
	assert.equal(
		await autonomousImageContextHash(context),
		"79f029b16be3e2f5c8663301e1dd9bf907b3c3b6457659939c4ecd8c0a0d6a95",
	);
	const first = await stage(join(parent, "a"), probeAt, reference);
	assert.deepEqual(await stage(join(parent, "b"), probeAt, reference), first);
	return first;
}
