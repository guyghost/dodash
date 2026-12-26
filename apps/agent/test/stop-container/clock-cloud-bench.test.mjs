import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const exec = promisify(execFile);
const cli = join(import.meta.dirname, "clock-cloud-bench.mjs");
it("V2: refuses arbitrary modes, extra parameters and an existing destination before launch", async () => {
	const dir = await mkdtemp(join(tmpdir(), "clock-cloud-refused-"));
	try {
		for (const args of [
			[],
			["--remote", dir],
			["--injected", dir, "--repeat"],
			["--injected", dir],
		]) {
			await expect(
				exec(process.execPath, [cli, ...args], { env: {} }),
			).rejects.toMatchObject({
				code: 1,
				stdout: "",
				stderr: expect.stringMatching(
					args.length === 2 && args[0] === "--injected" ? /EEXIST/ : /REFUSED/,
				),
			});
		}
		expect(await readdir(dir)).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
