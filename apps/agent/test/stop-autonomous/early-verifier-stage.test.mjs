import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import config from "./early-verifier/cloudflare.config.ts";
import { verifierProfiles } from "./early-verifier-profiles.mjs";
import {
	buildVerifierStage,
	verifierBundle,
	verifyVerifierOutput,
} from "./early-verifier-stage.mjs";

it("L2_BUILD: only exact modes select private, capability-free verifier profiles", async () => {
	for (const { mode, name } of verifierProfiles) {
		expect(config({ mode })).toStrictEqual({
			worker: {
				name,
				entrypoint: `${mode}.mjs`,
				compatibilityDate: "2026-12-22",
				compatibilityFlags: [],
				workersDev: false,
				previewUrls: false,
				triggers: [],
				env: {},
				exports: { VerifierService: { type: "worker" } },
			},
		});
	}
	for (const mode of [
		undefined,
		null,
		"",
		"early",
		"verify-pilot ",
		"verify-numeric_parity",
		"verify-observer/..",
		"verify-approval",
		"verify-stop",
		"verify-auditor",
		"VERIFY-COMMAND",
		["verify-command"],
	])
		expect(() => config({ mode })).toThrow("INVALID_PROFILE");
	for (const role of ["AUDITOR", "STOP", "APPROVAL", "command", ["PILOT"]]) {
		await expect(verifierBundle(role)).rejects.toThrow("INVALID_PROFILE");
		await expect(verifyVerifierOutput(null, role)).rejects.toThrow(
			"INVALID_PROFILE",
		);
	}
});

// The full matrix invokes the offline compiler eighteen times; opt in locally.
it.runIf(process.env.PAPER_EARLY_CROSS_CHECK === "1")(
	"L2_BUILD: double compilation binds role, name and module, rejects hidden outputs and drift",
	async () => {
		const root = await mkdtemp(join(tmpdir(), "early-verify-"));
		try {
			const parent = join(root, "build");
			const info = await buildVerifierStage(parent);
			await expect(buildVerifierStage(parent)).rejects.toMatchObject({
				code: "EEXIST",
			});
			expect(Object.keys(info)).toEqual(verifierProfiles.map((p) => p.role));
			for (const key of ["codeHash", "bundleHash", "configHash"])
				expect(
					new Set(Object.values(info).map((record) => record[key])).size,
				).toBe(9);
			for (const profile of verifierProfiles) {
				expect(info[profile.role]).toStrictEqual({
					...profile,
					mapHash: null,
					bytes: expect.any(Number),
					codeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
					configHash: expect.stringMatching(/^[a-f0-9]{64}$/),
					bundleHash: expect.stringMatching(/^[a-f0-9]{64}$/),
				});
			}
			const { role, mode } = info.COMMAND;
			const cwd = join(parent, "a", mode);
			const verify = () => verifyVerifierOutput(cwd, role);
			const out = join(cwd, ".cloudflare/output/v1"),
				folder = join(out, "workers/default");
			await expect(verifyVerifierOutput(cwd, "WATCH")).rejects.toThrow(
				"BUILD_MISMATCH",
			);
			for (const path of [
				join(out, "containers"),
				join(out, ".extra"),
				join(out, "../v2"),
				join(folder, "bundle/.map"),
			]) {
				await mkdir(path);
				await expect(verify()).rejects.toThrow("BUILD_MISMATCH");
				await rm(path, { recursive: true });
			}
			const workerPath = join(folder, "worker.config.json");
			const workerText = await readFile(workerPath, "utf8");
			const worker = JSON.parse(workerText);
			for (const patch of [
				{ name: info.BUDGET.name },
				{ workersDev: true },
				{ previewUrls: true },
				{ compatibilityFlags: ["nodejs_compat"] },
				{ env: { R2: { type: "r2" } } },
				{ triggers: [{ type: "scheduled", schedule: "* * * * *" }] },
				{ observability: { enabled: true } },
				{ exports: {} },
			]) {
				await writeFile(workerPath, JSON.stringify({ ...worker, ...patch }));
				await expect(verify()).rejects.toThrow("BUILD_MISMATCH");
			}
			await writeFile(
				workerPath,
				workerText.replace("{", '{"workersDev":true,'),
			);
			await expect(verify()).rejects.toThrow("BUILD_MISMATCH");
			await writeFile(workerPath, workerText);
			for (const file of [
				join(cwd, "cloudflare.config.ts"),
				join(cwd, `${mode}.mjs`),
				join(out, "config.json"),
				join(folder, `bundle/${mode}.js`),
			]) {
				const original = await readFile(file, "utf8");
				await writeFile(file, `${original}\n`);
				await expect(verify()).rejects.toThrow("BUILD_MISMATCH");
				await writeFile(file, original);
			}
			await expect(verify()).resolves.toStrictEqual(info.COMMAND);
			await rm(workerPath);
			await symlink(
				join(
					parent,
					"b",
					mode,
					".cloudflare/output/v1/workers/default/worker.config.json",
				),
				workerPath,
			);
			await expect(verify()).rejects.toThrow("BUILD_MISMATCH");
		} finally {
			await rm(root, { force: true, recursive: true });
		}
	},
	240000,
);
