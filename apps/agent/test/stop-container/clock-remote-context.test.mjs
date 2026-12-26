import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createClockCloudImage } from "./clock-cloud-context.mjs";
import { createClockRemoteImage } from "./clock-remote-context.mjs";

it("V2: the remote recipe adds a process-level cutoff without changing the local P2.1x bundle", async () => {
	const root = await mkdtemp(join(tmpdir(), "clock-remote-test-"));
	try {
		const local = join(root, "local"),
			remote = join(root, "remote");
		await Promise.all([
			createClockCloudImage(local),
			promisify(execFile)(process.execPath, [
				join(import.meta.dirname, "clock-remote-context.mjs"),
				remote,
			]),
		]);
		const files = await readdir(remote);
		expect(files.sort()).toEqual((await readdir(local)).sort());
		const read = (path) => readFile(join(path, "Dockerfile"), "utf8");
		const recipe = await read(local);
		expect(recipe).toContain(
			'ENTRYPOINT ["node", "--no-experimental-fetch", "server.mjs"]',
		);
		expect(await read(remote)).toBe(
			recipe.replace(
				"ENTRYPOINT [",
				'ENTRYPOINT ["/usr/bin/timeout", "--signal=TERM", "--kill-after=2s", "775s", ',
			),
		);
		expect(recipe).toContain("USER node");
		expect(recipe).toContain("COPY --chmod=0444");
		for (const name of files.filter((n) => n !== "Dockerfile")) {
			const bytes = await readFile(join(remote, name));
			expect(bytes.equals(await readFile(join(local, name)))).toBe(true);
		}
		await writeFile(join(remote, ".env"), "canary");
		await expect(createClockRemoteImage(remote)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(await readFile(join(remote, ".env"), "utf8")).toBe("canary");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 30000);
