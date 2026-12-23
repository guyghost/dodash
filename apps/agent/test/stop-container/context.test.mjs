import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const generator = join(import.meta.dirname, "context.mjs");

it("V2: builds only allowlisted files, refuses reused contexts, runs the detached Node worker through --once", async () => {
	const root = await mkdtemp(join(tmpdir(), "stop-context-"));
	const context = join(root, "image");
	try {
		await run(process.execPath, [generator, context]);
		expect((await readdir(context)).sort()).toEqual([
			"Dockerfile",
			"engine.mjs",
			"probe.mjs",
		]);
		const recipe = await readFile(join(context, "Dockerfile"), "utf8");
		expect(recipe.trim().split("\n")).toEqual([
			"FROM node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9",
			"WORKDIR /app",
			"COPY engine.mjs probe.mjs ./",
			"USER node",
			"EXPOSE 8080",
			'ENTRYPOINT ["node", "probe.mjs"]',
		]);
		const bundle = await readFile(join(context, "engine.mjs"), "utf8");
		expect(bundle).not.toMatch(
			/registerHooks|api\.hyperliquid\.xyz|sourceMappingURL|import\([^)]*\.ts['"]\)/,
		);
		const { stdout } = await run(process.execPath, ["probe.mjs", "--once"], {
			cwd: context,
			env: {},
			timeout: 110000,
		});
		const proof = JSON.parse(stdout);
		expect(proof.scenario).toBe("P2.1j");
		expect(proof.node).toBe(process.version);
		expect(
			proof.steps.map(({ revision, fingerprint }) => [revision, fingerprint]),
		).toEqual([
			[12, "7284aa9686519a1b1a1d15b4c24b8e2f544b187153b2aabc019bd531a4f7c021"],
			[13, "24f03e60c4e15c94cedec4932919617cfd925d2c4988b74f9383d10e7601a7f6"],
		]);
		await writeFile(join(context, ".env"), "canary");
		await expect(
			run(process.execPath, [generator, context]),
		).rejects.toMatchObject({ stderr: expect.stringContaining("EEXIST") });
		expect(await readFile(join(context, ".env"), "utf8")).toBe("canary");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 120000);
