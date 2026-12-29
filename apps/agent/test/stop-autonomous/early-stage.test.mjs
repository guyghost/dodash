import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ownerProfile from "./early/cloudflare.config.ts";
import { earlyAuthoritySigners } from "./early-authority-fixture.mjs";
import controlProfile from "./early-control/cloudflare.config.ts";
import { buildEarlyStage, earlyControlBundle } from "./early-stage.mjs";
import { compileAutonomousProfile } from "./stage.mjs";

// The automated tests stop at execFile. Exercise the real staging directories,
// image generator, bundles, configurations and compiled-artifact verifier.
vi.mock("node:child_process", async (original) => ({
	...(await original()),
	execFile: vi.fn(),
}));
const probe = Date.UTC(2027, 0, 2, 21, 30);
const image =
	"sha256:a2a156bb77548a31d6c016cca581602c14330a61deaf6a22718cc59d726ae10f";
const reference = (account) =>
	`registry.cloudflare.com/${account.repeat(32)}/dodash-paper-autonomous@${image}`;
let root;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "early-stage-"));
	execFile.mockReset();
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});
function offline(tamper = () => {}, trust, tamperOwner = () => {}) {
	execFile.mockImplementation((bin, args, { cwd, env }, callback) => {
		async function emit() {
			const mode = args.at(-1),
				control = mode === "early-control";
			expect(bin.endsWith("/node_modules/.bin/cf")).toBe(true);
			expect(args).toEqual(["deploy", "--dry-run", "--mode", mode]);
			expect(env).toEqual({
				PATH: process.env.PATH,
				HOME: cwd,
				CI: "1",
				WRANGLER_SEND_METRICS: "false",
				PAPER_AUTONOMOUS_PROBE_AT: String(probe),
				...(!control && trust
					? { PAPER_AUTONOMOUS_TRUST: JSON.stringify(trust) }
					: {}),
				...(control
					? {}
					: { PAPER_AUTONOMOUS_IMAGE: env.PAPER_AUTONOMOUS_IMAGE }),
			});
			vi.stubEnv("PAPER_AUTONOMOUS_PROBE_AT", env.PAPER_AUTONOMOUS_PROBE_AT);
			vi.stubEnv("PAPER_AUTONOMOUS_IMAGE", env.PAPER_AUTONOMOUS_IMAGE);
			vi.stubEnv("PAPER_AUTONOMOUS_TRUST", env.PAPER_AUTONOMOUS_TRUST);
			const {
				worker: { entrypoint, ...worker },
				containers,
			} = (control ? controlProfile : ownerProfile)({ mode });
			const out = join(cwd, ".cloudflare/output/v1"),
				folder = join(out, "workers/default/bundle");
			await mkdir(folder, { recursive: true });
			const code = await readFile(join(cwd, entrypoint), "utf8"),
				mainModule = `${mode}.js`;
			const modules = { [mainModule]: { type: "esm" } };
			if (control) {
				modules[`${mainModule}.map`] = { type: "sourcemap" };
				await writeFile(
					join(folder, `${mainModule}.map`),
					JSON.stringify({
						sources: [`../../../../../../${entrypoint}`],
						sourcesContent: [code],
					}),
				);
			} else {
				const path = join(out, "containers", worker.name);
				await mkdir(path, { recursive: true });
				await writeFile(
					join(path, "container.config.json"),
					JSON.stringify(containers[0]),
				);
				worker.exports.AutonomousOwner.container = worker.name;
			}
			worker.manifest = { type: "complete", mainModule, modules };
			await writeFile(join(folder, mainModule), code);
			if (control) await tamper({ out, folder, worker, cwd });
			else await tamperOwner({ folder, worker, mainModule, code });
			await writeFile(
				join(out, "workers/default/worker.config.json"),
				JSON.stringify(worker),
			);
		}
		emit().then(
			() => callback(null, { stdout: "--dry-run: exiting now", stderr: "" }),
			callback,
		);
	});
}
it("V2: reject unpinned references, imprecise clock, and a slot without a full 30-minute reserve before staging", async () => {
	for (const value of [
		probe + 60000,
		probe - 1,
		Date.UTC(2026, 11, 28, 21, 59),
		String(probe),
		NaN,
	])
		await expect(buildEarlyStage(root, value)).rejects.toThrow(
			"INVALID_PROBE_TIME",
		);
	for (const pin of [
		reference("0"),
		reference("b").replace(image, `sha256:${"b".repeat(64)}`),
		"latest",
	])
		await expect(buildEarlyStage(root, probe, pin)).rejects.toThrow(
			"INVALID_IMAGE",
		);
	await expect(buildEarlyStage(root, probe, reference("a"))).rejects.toThrow(
		"MISSING_TRUST",
	);
	await expect(
		buildEarlyStage(root, probe, undefined, { keys: {} }),
	).rejects.toThrow("BLOCKED");
	expect(execFile).not.toHaveBeenCalled();
});
it.each([undefined, "a"])(
	"V3: two reproducible private builds, isolated environment and immutable image (%s)",
	async (account) => {
		const trust = account ? (await earlyAuthoritySigners()).pins : null;
		offline(undefined, trust);
		const result = await buildEarlyStage(
			join(root, "stage"),
			probe,
			account && reference(account),
			trust,
		);
		expect(result).toMatchObject({
			probeAt: probe,
			image,
			schedule: "30 21 2 1 *",
			owner: { mapHash: null },
			control: { mapHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
		});
		expect(
			execFile.mock.calls.map(([, args, { env }]) => [
				args.at(-1),
				env.PAPER_AUTONOMOUS_IMAGE,
			]),
		).toEqual(
			Array(2)
				.fill([
					["early", reference(account ?? "0")],
					["early-control", undefined],
				])
				.flat(),
		);
		expect(
			await readFile(
				join(root, "stage/a/early-control/early-control.mjs"),
				"utf8",
			),
		).toBe(await earlyControlBundle());
	},
	30000,
);
it("V3: even an unbound differently named container in control output is rejected", async () => {
	offline(({ out }) =>
		mkdir(join(out, "containers", "extra"), { recursive: true }),
	);
	await writeFile(join(root, "early-control.mjs"), await earlyControlBundle());
	await expect(
		compileAutonomousProfile(root, "early-control", undefined, probe),
	).rejects.toThrow("UNEXPECTED_CONTAINER");
});
it.each(["egress", "size", "fixture", "watch", "trust", "x64-d", "x64-g"])(
	"V5: reject owner %s substitution before compiling control",
	async (kind) => {
		const pins = (await earlyAuthoritySigners()).pins;
		offline(undefined, pins, async ({ folder, worker, mainModule, code }) => {
			if (kind === "watch") worker.env.WATCH.exportName = "EarlyService";
			if (kind === "trust") worker.env.TRUST.value = null;
			if (kind === "x64-d") code += "\n// P2.1z10d-x64-qualification";
			if (kind === "x64-g") code += "\n// P2.1z10g-x64-qualification";
			if (kind === "fixture") code += "\nfunction seedClosed() {}";
			if (kind === "size") code = code.replace("standard-4", "standard-2");
			if (kind === "egress")
				code += "\nglobalThis.fetch(autonomousMarketUrl, {});";
			await writeFile(join(folder, mainModule), code);
		});
		await expect(
			buildEarlyStage(join(root, "stage"), probe, reference("a"), pins),
		).rejects.toMatchObject({ code: "ERR_ASSERTION" });
		expect(execFile).toHaveBeenCalledOnce();
	},
	30000,
);
it.each(["map", "binding", "drift", "fetch", "archive", "trigger"])(
	"V3: fail closed on control %s substitution",
	async (kind) => {
		offline(async ({ folder, worker, cwd }) => {
			if (kind === "map")
				await writeFile(
					join(folder, "early-control.js.map"),
					JSON.stringify({
						sources: ["../../../../../../early-control.mjs"],
						sourcesContent: ["wrong"],
					}),
				);
			if (kind === "fetch")
				await writeFile(
					join(folder, "early-control.js"),
					"\nconst leak = fetch;",
					{ flag: "a" },
				);
			if (kind === "archive")
				worker.env.MAILBOX.name = "dodash-paper-holdouts-2027";
			if (kind === "trigger")
				worker.triggers.push({ type: "scheduled", schedule: "30 23 29 12 *" });
			if (kind === "binding") worker.env.OWNER.exportName = "WrongService";
			if (kind === "drift" && cwd.endsWith("/b/early-control"))
				await writeFile(join(folder, "early-control.js"), "\n// drift", {
					flag: "a",
				});
		});
		await expect(
			buildEarlyStage(join(root, "stage"), probe),
		).rejects.toMatchObject({ code: "ERR_ASSERTION" });
		expect(execFile).toHaveBeenCalledTimes(kind === "drift" ? 4 : 2);
	},
	30000,
);
