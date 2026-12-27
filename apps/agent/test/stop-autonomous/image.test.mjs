import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { autonomousPolicy } from "@dodash/models";
import { expect, it } from "vitest";

const exec = promisify(execFile);
const generator = join(import.meta.dirname, "image.mjs");
it("V2/V3: reproducible isolated image, first three SWI vectors, fills, sale priority, exposure and midnight on the bundled C engine", async () => {
	const root = await mkdtemp(join(tmpdir(), "autonomous-image-"));
	const image = join(root, "image"),
		second = join(root, "second");
	try {
		await Promise.all(
			[image, second].map((directory) =>
				exec(process.execPath, [generator, directory]),
			),
		);
		const names = (await readdir(image)).sort();
		expect(names).toEqual([
			"Dockerfile",
			"paper-stop-autonomous-engine-tau.mjs",
			"paper-stop-autonomous-engine-worker.mjs",
			"server.mjs",
		]);
		expect((await readdir(second)).sort()).toEqual(names);
		for (const name of names) {
			const source = await readFile(join(image, name), "utf8");
			expect(source).toBe(await readFile(join(second, name), "utf8"));
			expect(source).not.toMatch(
				/registerHooks|\.fixture\.|oracle\.json|enduranceCandles|autonomousCandles|api\.hyperliquid\.xyz|sourceMappingURL|import\([^)]*\.ts['"]\)/,
			);
		}
		expect(
			(await readFile(join(image, "Dockerfile"), "utf8")).trim().split("\n"),
		).toEqual([
			"FROM node:22.23.3-bookworm-slim@sha256:3ed98443660ff48413b5af19ecefce3b9d50845a901a43420d47cc63a9fddbe9",
			"WORKDIR /app",
			`COPY --chmod=0444 ${names.slice(1).join(" ")} ./`,
			"USER node",
			"EXPOSE 8080",
			'ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]',
		]);
		const { stdout } = await exec(
			process.execPath,
			[
				"--no-experimental-fetch",
				join(import.meta.dirname, "image-probe.mjs"),
				join(image, "server.mjs"),
			],
			{ cwd: root, env: {}, timeout: 220000, maxBuffer: 16384 },
		);
		expect(
			stdout
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line)),
		).toEqual([
			{ vectors: 3, oracleSha256: autonomousPolicy.oracleSha256 },
			{ revisions: 3, sales: 1 },
			{ revisions: 18, sales: 3 },
			{ journal: "STOP", revision: 2 },
		]);
		await writeFile(join(image, ".env"), "canary");
		await expect(
			exec(process.execPath, [generator, image]),
		).rejects.toMatchObject({ stderr: expect.stringContaining("EEXIST") });
		expect(await readFile(join(image, ".env"), "utf8")).toBe("canary");
	} finally {
		await rm(root, { force: true, recursive: true });
	}
}, 240000);
