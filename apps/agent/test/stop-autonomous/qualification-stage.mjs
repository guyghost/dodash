// Local builder only. Never deploy from the repository, rebuild an image or
// add a qualification mode to the regular release command.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
	autonomousQualificationImage as image,
	inspectAutonomousQualificationTick,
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
// Like the native image, drop unused exports (in particular the historical
// fixtures) of the model barrel. Never bundle Node host adapters or an oracle.
export async function qualificationBundle(fixture = false) {
	const entry = fixture
		? "qualification-workerd-fixture.mjs"
		: "qualification.mjs";
	const { outputFiles, metafile } = await build({
		absWorkingDir: dir,
		entryPoints: [entry],
		format: "esm",
		target: "es2022",
		bundle: true,
		metafile: true,
		write: false,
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
	for (const [path, input] of Object.entries(out.inputs)) {
		if (!input.bytesInOutput) continue;
		assert.ok(
			path === entry ||
				path === "../abc-lab/indicators-fixture.ts" ||
				path === "../../scripts/paper-stop-autonomous-proof.mjs" ||
				/^(?:(?:qualification-(?:worker|port|engine|inputs|journal)|wire|control-limit|engine)\.mjs|\.\.\/\.\.\/\.\.\/\.\.\/(?:models\/dist\/paper-[\w.-]+\.js|models\/dist\/paper-abc-holdout\.json|packages\/domain\/dist\/market\.js))$/.test(
					path,
				),
			path,
		);
	}
	const code = outputFiles[0].text;
	if (!fixture) {
		assert.doesNotMatch(
			code,
			/\bARM\b|\bSIMULATE\b|api\.hyperliquid|https:\/\/|(?<!port\.)\bfetch\s*\((?!\) \{)|COMPUTE|oracle\.json/,
		);
		assert.equal(code.match(/\.start\(/g)?.length, 1);
		assert.equal(code.match(/port\.fetch\(/g)?.length, 2);
	}
	return code;
}
async function stage(cwd, probeAt, reference) {
	await mkdir(cwd, { mode: 0o700 });
	await copyFile(
		join(dir, "qualification/cloudflare.config.ts"),
		join(cwd, "cloudflare.config.ts"),
	);
	const bundle = await qualificationBundle();
	await writeFile(join(cwd, "qualification.mjs"), bundle, {
		flag: "wx",
		mode: 0o600,
	});
	const { code, worker, container, mainModule } =
		await compileAutonomousProfile(cwd, "qualification", reference, probeAt);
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
	assert.deepEqual(sources, ["../../../../../../qualification.mjs"]);
	assert.deepEqual(sourcesContent, [bundle]);
	assert.match(code, /enableInternet: false/);
	assert.doesNotMatch(code, /api\.hyperliquid|https:\/\/|COMPUTE|oracle\.json/);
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
export async function buildQualificationStage(parent, probeAt, pinned) {
	assert.equal(
		inspectAutonomousQualificationTick(probeAt, probeAt, probeAt),
		"ADMIT",
	);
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
