// Offline only. All compiler directories are fresh; no release or account state.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
	copyFile,
	lstat,
	mkdir,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { verifyCompiledArtifacts } from "./early-stage.mjs";
import { verifierBundle, verifierModule } from "./early-verifier-bundle.mjs";
import {
	verifierProfile,
	verifierProfiles,
} from "./early-verifier-profiles.mjs";
import { compileAutonomousProfile } from "./stage.mjs";

export { verifierBundle };

const config = "cloudflare.config.ts";
const source = join(import.meta.dirname, "early-verifier", config);
const mismatch = "BUILD_MISMATCH";
const privateDirectory = { mode: 0o700 };
function expectedWorker({ mode, name }) {
	const mainModule = `${mode}.js`;
	return {
		name,
		compatibilityDate: "2026-12-22",
		compatibilityFlags: [],
		triggers: [],
		workersDev: false,
		previewUrls: false,
		env: {},
		exports: { VerifierService: { type: "worker" } },
		manifest: {
			type: "complete",
			mainModule,
			modules: { [mainModule]: { type: "esm" } },
		},
	};
}

// Check the complete output before reading it, including hidden resources,
// extra versions, empty directories, links and unexpected sidecar modules.
async function directory(path, names) {
	assert.ok((await lstat(path)).isDirectory(), mismatch);
	assert.deepEqual((await readdir(path)).sort(), names, mismatch);
}
async function bytes(path) {
	const entry = await lstat(path);
	assert.ok(entry.isFile() && entry.nlink === 1, mismatch);
	return readFile(path);
}
async function same(path, expected) {
	assert.ok((await bytes(path)).equals(Buffer.from(expected)), mismatch);
}
async function inspect(cwd, profile, bundle) {
	const { mode } = profile;
	assert.equal(basename(cwd), mode, mismatch);
	const worker = expectedWorker(profile);
	const { mainModule } = worker.manifest;
	const cf = join(cwd, ".cloudflare"),
		output = join(cf, "output"),
		root = join(output, "v1"),
		folder = join(root, "workers/default");
	for (const dir of [cwd, cf])
		assert.ok((await lstat(dir)).isDirectory(), mismatch);
	await directory(output, ["v1"]);
	await directory(root, ["config.json", "workers"]);
	await directory(join(root, "workers"), ["default"]);
	await directory(folder, ["bundle", "worker.config.json"]);
	await directory(join(folder, "bundle"), [mainModule]);
	await same(join(cwd, config), await readFile(source));
	await same(join(cwd, `${mode}.mjs`), bundle);
	// Pinned compiler serializes compact JSON. Byte equality rejects duplicate
	// keys, even when JSON.parse would appear to yield the expected permissions.
	await same(
		join(root, "config.json"),
		JSON.stringify({
			producer: { name: "wrangler", version: "4.173.1" },
			buildContext: { isPreview: false, mode },
		}),
	);
	await same(join(folder, "worker.config.json"), JSON.stringify(worker));
	const code = await verifierModule(mode, bundle);
	await same(join(folder, "bundle", mainModule), code);
	const info = await verifyCompiledArtifacts(cwd, mode, bundle, {
		worker,
		mainModule,
		code,
		container: null,
	});
	return Object.freeze({
		...profile,
		...info,
		bundleHash: hash("sha256", bundle, "hex"),
	});
}

export async function verifyVerifierOutput(cwd, role) {
	const profile = verifierProfile(role);
	return inspect(cwd, profile, await verifierBundle(role));
}

export async function buildVerifierStage(parent) {
	await mkdir(parent, privateDirectory);
	const results = {};
	for (const pass of ["a", "b"]) {
		const path = join(parent, pass);
		await mkdir(path, privateDirectory);
		for (const profile of verifierProfiles) {
			const { mode, role } = profile;
			const cwd = join(path, mode);
			await mkdir(cwd, privateDirectory);
			const bundle = await verifierBundle(role);
			await copyFile(source, join(cwd, config));
			await writeFile(join(cwd, `${mode}.mjs`), bundle, {
				flag: "wx",
				mode: 0o600,
			});
			const compiled = await compileAutonomousProfile(cwd, mode);
			assert.equal(compiled.container, null, mismatch);
			const info = await inspect(cwd, profile, bundle);
			assert.equal(
				info.codeHash,
				hash("sha256", compiled.code, "hex"),
				mismatch,
			);
			if (pass === "a") results[role] = info;
			else assert.deepEqual(info, results[role], mismatch);
		}
	}
	// No compiler remains able to add another resource to a previously checked tree.
	for (const pass of ["a", "b"]) {
		const path = join(parent, pass);
		await directory(path, verifierProfiles.map((p) => p.mode).sort());
		for (const { mode, role } of verifierProfiles)
			assert.deepEqual(
				await verifyVerifierOutput(join(path, mode), role),
				results[role],
				mismatch,
			);
	}
	return Object.freeze(results);
}
