// Offline only: regenerate the pinned native context, then independently stage
// the synthetic owner and its private supervisor twice. No deployment command.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
	copyFile,
	mkdir,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { earlyBundle } from "./early-bundle.mjs";
import { createEarlyImage } from "./image.mjs";
import { autonomousImageContextHash } from "./linux.mjs";
import {
	autonomousImageReference,
	compileAutonomousProfile,
} from "./stage.mjs";

const dir = import.meta.dirname,
	name = "dodash-paper-autonomous",
	supervisor = `${name}-control`;
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const nativePin =
	"8bb3cd0a746059730f4387624d6d2a71967663a890ea7d954643d29b973bfc4f";
const { build } = createRequire(
	createRequire(import.meta.url).resolve("wrangler"),
)("esbuild");
function safe(code, control) {
	// Two denied handlers in control. Owner also has its default denial and
	// exactly two calls to the private TCP port; no extra fetch capability.
	// cf preserves the anonymous default denial's name via __name(...,"fetch").
	const handlers = control
		? code
		: code.replace(
				/(__name\(\(\) => new Response\(null, \{ status: 403 \}\), )"fetch"\)/,
				'$1"denial")',
			);
	assert.equal(handlers.match(/\bfetch\b/g)?.length, control ? 2 : 5);
	assert.doesNotMatch(
		code,
		/\bCOMPUTE\b|earlyDossier|generateKey|\.sign\(|http:\/\/local|\bprocess\.env|oracle\.json|globalThis\.fetch|\bWebSocket\b|node:(?:fs|net|http|child_process)|(?<!port\.)\bfetch\s*\((?!\)\s*\{)/,
	);
	if (control) {
		assert.match(code, /P2\.1z10-v1-control/);
		assert.doesNotMatch(
			code,
			/\bARM\b|\bSIMULATE\b|https?:\/\/|hyperliquid|\.fetch\b|\.container\b|enableInternet|getTcpPort|node:/,
		);
	} else {
		assert.match(code, /\bEarlyService\b/);
		// The two immutable market URL literals belong to the shared validator
		// and synthetic tape. All actual calls must use the private engine port.
		assert.equal(
			code.match(/https:\/\/api\.hyperliquid\.xyz\/info["']/g)?.length,
			2,
		);
		assert.ok(
			!/https?:\/\/(?!(?:engine\/early\/v1|api\.hyperliquid\.xyz\/info)["']|stately\.ai\/docs\/persistence\b)/.test(
				code,
			),
			"EXTERNAL_URL",
		);
		assert.match(code, /http:\/\/engine\/early\/v1/);
		assert.match(code, /enableInternet:\s*false/);
		assert.doesNotMatch(
			code,
			/enableInternet:\s*(?!\s*false)|\bscheduled\s*\(/,
		);
		assert.equal(code.match(/port\.fetch\(/g)?.length, 2);
		assert.equal(code.match(/container\.start\(/g)?.length, 1);
	}
}
export async function earlyControlBundle() {
	const { metafile, outputFiles } = await build({
		absWorkingDir: dir,
		entryPoints: ["early-control.mjs"],
		format: "esm",
		target: "es2022",
		bundle: true,
		metafile: true,
		write: false,
		legalComments: "none",
		external: ["cloudflare:workers"],
	});
	assert.equal(outputFiles.length, 1);
	const [out] = Object.values(metafile.outputs);
	assert.deepEqual(Object.keys(out.inputs).sort(), [
		"control-limit.mjs",
		"early-control-worker.mjs",
		"early-control.mjs",
	]);
	assert.deepEqual(
		out.imports.map((i) => i.path),
		["cloudflare:workers"],
	);
	assert.deepEqual(out.exports.sort(), [
		"ControlService",
		"EarlyControl",
		"default",
	]);
	const code = outputFiles[0].text;
	safe(code, true);
	return code;
}
function expected(control, probeAt, schedule, mainModule) {
	const env = {
		VERSION: { type: "version-metadata" },
		PROBE_AT: { type: "json", value: probeAt },
	};
	const sqlite = { type: "durable-object", storage: "sqlite" };
	return {
		name: control ? supervisor : name,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		workersDev: false,
		previewUrls: false,
		...(control
			? {
					observability: { enabled: true, headSamplingRate: 1 },
					triggers: [{ type: "scheduled", schedule }],
					env: {
						...env,
						OWNER: { type: "worker", worker: name, exportName: "EarlyService" },
						CONTROL: {
							type: "durable-object",
							worker: supervisor,
							exportName: "EarlyControl",
						},
					},
					exports: { EarlyControl: sqlite },
				}
			: {
					triggers: [],
					env: {
						...env,
						OWNER: {
							type: "durable-object",
							worker: name,
							exportName: "AutonomousOwner",
						},
						IMAGE: { type: "json", value: image },
					},
					exports: {
						AutonomousOwner: { ...sqlite, container: name },
						EarlyService: { type: "worker" },
					},
				}),
		manifest: {
			type: "complete",
			mainModule,
			modules: {
				[mainModule]: { type: "esm" },
				...(control ? { [`${mainModule}.map`]: { type: "sourcemap" } } : {}),
			},
		},
	};
}
async function stage(parent, mode, probeAt, schedule, reference) {
	const control = mode === "early-control",
		cwd = join(parent, mode);
	await mkdir(cwd, { mode: 0o700 });
	await copyFile(
		join(dir, mode, "cloudflare.config.ts"),
		join(cwd, "cloudflare.config.ts"),
	);
	const bundle = await (control ? earlyControlBundle() : earlyBundle());
	safe(bundle, control);
	await writeFile(join(cwd, `${mode}.mjs`), bundle, {
		flag: "wx",
		mode: 0o600,
	});
	const { worker, container, code, mainModule } =
		await compileAutonomousProfile(
			cwd,
			mode,
			control ? undefined : reference,
			probeAt,
		);
	assert.equal(mainModule, `${mode}.js`);
	assert.deepEqual(
		container,
		control
			? null
			: {
					name,
					schedulingPolicy: "durable-object",
					images: { base: { reference } },
					ssh: { enabled: false },
				},
	);
	assert.deepEqual(worker, expected(control, probeAt, schedule, mainModule));
	const out = join(cwd, ".cloudflare/output/v1");
	assert.deepEqual(await readdir(join(out, "workers")), ["default"]);
	if (!control)
		assert.deepEqual(await readdir(join(out, "containers")), [name]);
	const folder = join(out, "workers/default/bundle");
	assert.deepEqual(
		(await readdir(folder)).sort(),
		Object.keys(worker.manifest.modules).sort(),
	);
	let mapHash = null;
	// Only control has observability; only its own prebundle may be embedded.
	if (control) {
		const map = await readFile(join(folder, `${mainModule}.map`), "utf8");
		const { sources, sourcesContent, sourceRoot } = JSON.parse(map);
		assert.deepEqual(sources, [`../../../../../../${mode}.mjs`]);
		assert.ok(!sourceRoot);
		assert.ok(
			Array.isArray(sourcesContent) &&
				sourcesContent.length === 1 &&
				sourcesContent[0] === bundle,
			"INVALID_MAP",
		);
		mapHash = hash("sha256", map, "hex");
	}
	safe(code, control);
	return {
		codeHash: hash("sha256", code, "hex"),
		mapHash,
		configHash: digest([worker, container]),
		bytes: Buffer.byteLength(code),
	};
}
export async function buildEarlyStage(parent, probeAt, pinned = undefined) {
	if (
		!Number.isSafeInteger(probeAt) ||
		probeAt % 60000 !== 0 ||
		probeAt < Date.UTC(2026, 11, 28, 22) ||
		probeAt > Date.UTC(2027, 0, 2, 21, 30)
	)
		throw Error("INVALID_PROBE_TIME");
	const reference = autonomousImageReference(image, pinned);
	const date = new Date(probeAt),
		schedule = `${date.getUTCMinutes()} ${date.getUTCHours()} ${date.getUTCDate()} ${date.getUTCMonth() + 1} *`;
	await mkdir(parent, { mode: 0o700 });
	const context = join(parent, "context");
	await createEarlyImage(context);
	const contextHash = await autonomousImageContextHash(context);
	assert.equal(contextHash, nativePin);
	async function pair(path) {
		await mkdir(path, { mode: 0o700 });
		const owner = await stage(path, "early", probeAt, schedule, reference);
		const control = await stage(
			path,
			"early-control",
			probeAt,
			schedule,
			reference,
		);
		return { owner, control };
	}
	const { owner, control } = await pair(join(parent, "a"));
	assert.deepEqual(await pair(join(parent, "b")), { owner, control });
	return {
		image,
		contextHash,
		probeAt,
		schedule,
		owner,
		control,
		codeHash: digest([owner.codeHash, control.codeHash, control.mapHash]),
		configHash: digest([owner.configHash, control.configHash]),
	};
}
