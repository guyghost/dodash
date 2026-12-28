import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("V3: private DAY port flushes C3 headers, settles BOOK before the native response and preserves exactly one SOL sale", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "signed-engine-"));
	try {
		const { stdout } = await promisify(execFile)(
			process.execPath,
			[
				"--no-experimental-fetch",
				join(import.meta.dirname, "signed-engine-probe.mjs"),
			],
			{ cwd, env: {}, timeout: 60000, maxBuffer: 16384 },
		);
		expect(JSON.parse(stdout)).toEqual({
			environment: "OFFLINE",
			authorization: "NOT_AUTHORIZED",
			run: "PAPER-C-20270131-v1",
			revision: 3,
			entries: 1,
			ordinaryExits: 0,
			stops: 1,
		});
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
}, 70000);
