import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { autonomousPolicy, STOP_DAY } from "@dodash/models";
import { digest } from "../../scripts/paper-stop-autonomous-proof.mjs";
import { verifierProfiles } from "./early-verifier-profiles.mjs";
import { qualifyLinux } from "./linux.mjs";
import { rehearseWorker } from "./workerd.mjs";

const run = promisify(execFile);
const base = import.meta.dirname,
	root = resolve(base, "../../../..");
const name = "dodash-paper-autonomous";
// The public diagnostic always uses the placeholder. A private operator can
// re-stage only the exact manifest already verified by both Linux builds.
export function autonomousImageReference(image, pinned) {
	if (
		typeof image !== "string" ||
		!/^sha256:(?!0{64})[a-f0-9]{64}$/.test(image)
	)
		throw Error("INVALID_IMAGE");
	const reference = (account) =>
		`registry.cloudflare.com/${account}/${name}@${image}`;
	if (pinned === undefined) return reference("0".repeat(32));
	const account = typeof pinned === "string" && pinned.split("/")[1];
	if (
		!account ||
		!/^(?!0{32})[a-f0-9]{32}$/.test(account) ||
		pinned !== reference(account)
	)
		throw Error("INVALID_IMAGE");
	return pinned;
}
// Build in private, fresh directories. Do not copy .env, .dev.vars, account
// credentials or a previous .cloudflare build. Use only the workspace toolchain.
export async function compileAutonomousProfile(
	cwd,
	mode,
	reference,
	probeAt,
	earlyTrust,
) {
	const verifier = verifierProfiles.some((profile) => profile.mode === mode);
	if (
		(typeof mode === "string" && mode.startsWith("verify-") && !verifier) ||
		(verifier && [reference, probeAt, earlyTrust].some((v) => v !== undefined))
	)
		throw Error("INVALID_PROFILE");
	const control =
		verifier ||
		[
			"early-control",
			"early-control-rest",
			"x64-control",
			"x64-control-rest",
		].includes(mode);
	const application =
		mode === "x64" || mode === "x64-rest" ? "dodash-paper-early-x64" : name;
	const modules = join(cwd, "node_modules");
	await mkdir(join(modules, ".bin"), { recursive: true, mode: 0o700 });
	await copyFile(join(base, "package.json"), join(cwd, "package.json"));
	await symlink(join(root, "node_modules/cf"), join(modules, "cf"));
	for (const path of ["wrangler", ".bin/wrangler"])
		await symlink(
			resolve(base, "../../node_modules", path),
			join(modules, path),
		);
	const { stdout, stderr } = await run(
		join(root, "node_modules/.bin/cf"),
		["deploy", "--dry-run", "--mode", mode],
		{
			cwd,
			timeout: 60000,
			env: {
				PATH: process.env.PATH,
				HOME: cwd,
				CI: "1",
				WRANGLER_SEND_METRICS: "false",
				...(mode === "early" && earlyTrust
					? { PAPER_AUTONOMOUS_TRUST: JSON.stringify(earlyTrust) }
					: {}),
				...(control ? {} : { PAPER_AUTONOMOUS_IMAGE: reference }),
				...(probeAt === undefined
					? {}
					: { PAPER_AUTONOMOUS_PROBE_AT: String(probeAt) }),
			},
		},
	);
	assert.match(stdout + stderr, /--dry-run: exiting now/);
	const out = join(cwd, ".cloudflare/output/v1");
	const get = async (path) =>
		JSON.parse(await readFile(join(out, path), "utf8"));
	const worker = await get("workers/default/worker.config.json");
	let container = null;
	if (control) {
		// Inspect the output tree, not just the binding: a second, unbound
		// container declaration would still be a deployment effect.
		const entry = (await readdir(out, { withFileTypes: true })).find(
			(e) => e.name === "containers",
		);
		if (
			entry &&
			(!entry.isDirectory() || (await readdir(join(out, entry.name))).length)
		)
			throw Error("UNEXPECTED_CONTAINER");
	} else
		container = await get(`containers/${application}/container.config.json`);
	const mainModule = `${mode}.js`;
	const code = await readFile(
		join(out, "workers/default/bundle", mainModule),
		"utf8",
	);
	return { worker, container, mainModule, code };
}
async function dryRun(dir, mode, image, reference) {
	const cwd = join(dir, mode);
	await mkdir(cwd, { mode: 0o700 });
	for (const file of ["cloudflare.config.ts", `${mode}.mjs`])
		await copyFile(join(base, file), join(cwd, file));
	const { worker, container, mainModule, code } =
		await compileAutonomousProfile(cwd, mode, reference);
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
		triggers: [],
		env: {
			OWNER: {
				type: "durable-object",
				worker: name,
				exportName: "AutonomousOwner",
			},
			...(mode === "dormant"
				? {
						VERSION: { type: "version-metadata" },
						IMAGE: { type: "json", value: image },
					}
				: {}),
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
			modules: { [mainModule]: { type: "esm" } },
		},
	});
	assert.doesNotMatch(
		code,
		/\.start\(|setAlarm|scheduled\(|hyperliquid|\.fetch\(|\bARM\b|\bSIMULATE\b/,
	);
	return {
		code,
		codeHash: hash("sha256", code, "hex"),
		configHash: digest([worker, container, autonomousPolicy, STOP_DAY.startAt]),
	};
}
export async function buildAutonomousStage(dir, pinned) {
	const paths = [join(dir, "a"), join(dir, "b")];
	for (const path of paths) await mkdir(path, { mode: 0o700 });
	const linux = await qualifyLinux(...paths);
	const { image } = linux;
	const reference = autonomousImageReference(image, pinned);
	async function pair(mode) {
		const first = await dryRun(paths[0], mode, image, reference);
		assert.deepEqual(first, await dryRun(paths[1], mode, image, reference));
		return first;
	}
	const rollback = await pair("rollback");
	const { code, codeHash, configHash } = await pair("dormant");
	const local = await rehearseWorker(join(dir, "workerd"), {
		dormant: code,
		rollback: rollback.code,
	});
	const rollbackHash = digest([rollback.codeHash, rollback.configHash]);
	const stage = {
		codeHash,
		configHash,
		image,
		rollbackHash,
		buildHash: digest([
			linux.contextHash,
			image,
			codeHash,
			configHash,
			rollbackHash,
		]),
		testsHash: digest([linux, local]),
	};
	return { stage, linux, local };
}
