import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { it } from "vitest";

it("V2: isolated qualification bundle in workerd denies HTTP and refuses off-slot Cron without creating an object", async () => {
	const dir = await mkdtemp(join(tmpdir(), "paper-qualification-"));
	try {
		await promisify(execFile)(
			process.execPath,
			[
				"-e",
				`Promise.all([import('./qualification-stage.mjs'),import('./qualification-workerd.mjs')]).then(async ([{qualificationBundle},{checkQualificationDenial}])=>checkQualificationDenial(process.argv[1],await qualificationBundle()))`,
				dir,
			],
			{ cwd: import.meta.dirname, timeout: 45000 },
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 50000);
