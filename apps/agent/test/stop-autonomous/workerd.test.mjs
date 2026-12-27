import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("V3: real workerd SQLite fragments, durable alarm handoff, duplicate, private HTTP denial, STOP and teardown", async () => {
	const dir = await mkdtemp(join(tmpdir(), "paper-workerd-"));
	try {
		const { stdout } = await promisify(execFile)(
			process.execPath,
			[
				"-e",
				`import('./workerd.mjs').then(async ({rehearseWorker})=>console.log(JSON.stringify(await rehearseWorker(process.argv[1]))))`,
				dir,
			],
			{ cwd: import.meta.dirname, timeout: 85000 },
		);
		expect(JSON.parse(stdout.trim())).toMatchObject({
			revision: 1,
			code: "STOP",
			cleared: true,
			confirmed: true,
			duplicate: "DUPLICATE",
			destroys: 1,
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 90000);
