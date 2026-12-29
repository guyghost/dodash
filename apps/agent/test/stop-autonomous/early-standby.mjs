// Offline only. No account, release keys, trigger deployment or active bundle.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
	copyFile,
	mkdir,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { verifyCompiledArtifacts } from "./early-stage.mjs";
import { compileAutonomousProfile } from "./stage.mjs";

const mode = "early-control-rest";
const name = "dodash-paper-autonomous-control";
const mainModule = `${mode}.js`;
// Pin the entire reviewed output, including the no-op scheduled handler. Two
// identical builds alone would also accept the same unwanted code twice.
const codeHash =
	"48217ab6911347ec3ef6a3b188b3a75a37c95be6d53461119d2ce6c3d5b158bd";
const sqlite = { type: "durable-object", storage: "sqlite" };
const local = (exportName) => ({
	type: "durable-object",
	worker: name,
	exportName,
});
const expected = {
	name,
	compatibilityDate: "2026-12-22",
	compatibilityFlags: ["nodejs_compat"],
	workersDev: false,
	previewUrls: false,
	triggers: [],
	env: { CONTROL: local("EarlyControl"), SUPERVISOR: local("EarlySupervisor") },
	exports: {
		ControlService: { type: "worker" },
		EarlyControl: sqlite,
		EarlySupervisor: sqlite,
	},
	manifest: {
		type: "complete",
		mainModule,
		modules: { [mainModule]: { type: "esm" } },
	},
};

// Wrangler distinguishes an absent crons key (leave unchanged) from [] (clear).
// Never derive a Worker name or a schedule from an operator-supplied string.
export function earlyTriggerConfig(action) {
	if (action !== "SET_TEST_CRON" && action !== "CLEAR_TEST_CRON")
		throw Error("INVALID_PROFILE");
	return {
		name,
		compatibility_date: expected.compatibilityDate,
		workers_dev: false,
		preview_urls: false,
		triggers: { crons: action === "SET_TEST_CRON" ? ["17 4 19 6 *"] : [] },
	};
}

export function verifyEarlyStandby({
	worker,
	container,
	mainModule: entry,
	code,
}) {
	if (
		container !== null ||
		entry !== mainModule ||
		typeof code !== "string" ||
		hash("sha256", code, "hex") !== codeHash
	)
		throw Error("BUILD_MISMATCH");
	assert.deepEqual(worker, expected, "BUILD_MISMATCH");
}

// Re-open both outputs after the last compiler exits. In particular a separate
// resource alongside workers/ would be a deploy effect even without a binding.
export async function verifyStandbyOutput(cwd) {
	const root = join(cwd, ".cloudflare/output/v1");
	const read = (file) => readFile(join(root, file), "utf8");
	const worker = "workers/default";
	const files = [
		"config.json",
		`${worker}/worker.config.json`,
		`${worker}/bundle/${mainModule}`,
	];
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	if (entries.some((e) => !e.isDirectory() && !e.isFile()))
		throw Error("BUILD_MISMATCH");
	assert.deepEqual(
		entries
			.filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name))
			.sort(),
		files.map((f) => join(root, f)).sort(),
		"BUILD_MISMATCH",
	);
	assert.deepEqual(
		JSON.parse(await read(files[0])),
		{
			producer: { name: "wrangler", version: "4.173.1" },
			buildContext: { isPreview: false, mode },
		},
		"BUILD_MISMATCH",
	);
	verifyEarlyStandby({
		worker: JSON.parse(await read(files[1])),
		container: null,
		mainModule,
		code: await read(files[2]),
	});
}

export async function buildEarlyStandby(parent) {
	await mkdir(parent, { mode: 0o700 });
	async function stage(id) {
		const cwd = join(parent, id);
		await mkdir(cwd, { mode: 0o700 });
		const config = "cloudflare.config.ts";
		await copyFile(join(import.meta.dirname, mode, config), join(cwd, config));
		const entry = `${mode}.mjs`;
		await copyFile(join(import.meta.dirname, entry), join(cwd, entry));
		const result = await compileAutonomousProfile(cwd, mode);
		verifyEarlyStandby(result);
		return verifyCompiledArtifacts(
			cwd,
			mode,
			await readFile(join(cwd, entry), "utf8"),
			result,
		);
	}
	const first = await stage("a");
	assert.deepEqual(await stage("b"), first, "BUILD_MISMATCH");
	for (const id of ["a", "b"]) await verifyStandbyOutput(join(parent, id));
	// Keep the two operator-only files outside both cf build directories.
	for (const action of ["SET_TEST_CRON", "CLEAR_TEST_CRON"]) {
		await writeFile(
			join(parent, `${action}.json`),
			JSON.stringify(earlyTriggerConfig(action)),
			{ flag: "wx", mode: 0o600 },
		);
	}
	return first;
}
