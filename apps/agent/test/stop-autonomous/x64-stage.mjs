// Offline build only. Standby and active profiles share identities, never a trigger.
import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyCompiledArtifacts } from "./early-stage.mjs";
import { createEarlyImage } from "./image.mjs";
import { autonomousImageContextHash } from "./linux.mjs";
import {
	autonomousImageReference,
	compileAutonomousProfile,
} from "./stage.mjs";
import { validateX64Code, x64Bundle } from "./x64-bundle.mjs";

const owner = "dodash-paper-early-x64",
	supervisor = `${owner}-control`;
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const modes = ["x64-rest", "x64-control-rest", "x64", "x64-control"];
export function verifyX64Profile(
	mode,
	probeAt,
	reference,
	{ worker, container, code, mainModule },
) {
	assert.ok(modes.includes(mode), "INVALID_PROFILE");
	const control = mode.startsWith("x64-control"),
		active = !mode.endsWith("-rest");
	const name = control ? supervisor : owner;
	const role = control ? "EarlyControl" : "AutonomousOwner";
	const d = new Date(probeAt);
	const schedule = `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`;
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
	assert.deepEqual(worker, {
		name,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: ["nodejs_compat"],
		workersDev: false,
		previewUrls: false,
		...(active
			? { observability: { enabled: true, headSamplingRate: 1 } }
			: {}),
		triggers: control && active ? [{ type: "scheduled", schedule }] : [],
		env: {
			VERSION: { type: "version-metadata" },
			[control ? "CONTROL" : "OWNER"]: {
				type: "durable-object",
				worker: name,
				exportName: role,
			},
			...(!control ? { IMAGE: { type: "json", value: image } } : {}),
			...(active ? { PROBE_AT: { type: "json", value: probeAt } } : {}),
			...(control && active
				? {
						OWNER: {
							type: "worker",
							worker: owner,
							exportName: "EarlyService",
						},
					}
				: {}),
		},
		exports: {
			[role]: {
				type: "durable-object",
				storage: "sqlite",
				...(!control ? { container: name } : {}),
			},
			...(active
				? { [control ? "ControlService" : "EarlyService"]: { type: "worker" } }
				: {}),
		},
		manifest: {
			type: "complete",
			mainModule,
			modules: {
				[mainModule]: { type: "esm" },
				...(active ? { [`${mainModule}.map`]: { type: "sourcemap" } } : {}),
			},
		},
	});
	validateX64Code(mode, code);
}
export async function buildX64Stage(parent, probeAt, pinned) {
	if (
		!Number.isSafeInteger(probeAt) ||
		probeAt % 60000 !== 0 ||
		probeAt < Date.UTC(2026, 11, 29) ||
		probeAt > Date.UTC(2027, 0, 2, 20, 30)
	)
		throw Error("INVALID_PROBE_TIME");
	const reference = autonomousImageReference(image, pinned);
	await mkdir(parent, { mode: 0o700 });
	const context = join(parent, "context");
	await createEarlyImage(context);
	const contextHash = await autonomousImageContextHash(context);
	assert.equal(
		contextHash,
		"8bb3cd0a746059730f4387624d6d2a71967663a890ea7d954643d29b973bfc4f",
	);
	async function stage(path) {
		await mkdir(path, { mode: 0o700 });
		const profiles = {};
		for (const mode of modes) {
			const cwd = join(path, mode),
				config = "cloudflare.config.ts";
			await mkdir(cwd, { mode: 0o700 });
			await copyFile(
				join(import.meta.dirname, mode.replace(/-rest$/, ""), config),
				join(cwd, config),
			);
			const bundle = await x64Bundle(mode);
			await writeFile(join(cwd, `${mode}.mjs`), bundle, {
				flag: "wx",
				mode: 0o600,
			});
			const result = await compileAutonomousProfile(
				cwd,
				mode,
				reference,
				mode.endsWith("-rest") ? undefined : probeAt,
			);
			verifyX64Profile(mode, probeAt, reference, result);
			profiles[mode] = await verifyCompiledArtifacts(cwd, mode, bundle, result);
		}
		return profiles;
	}
	const profiles = await stage(join(parent, "a"));
	assert.deepEqual(await stage(join(parent, "b")), profiles);
	return { image, contextHash, probeAt, profiles };
}
