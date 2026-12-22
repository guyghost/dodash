import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("V1: CLI refuses missing or extra arguments before opening the relay", () => {
	const script = fileURLToPath(new URL("./workerd-pilot.mjs", import.meta.url));
	for (const args of [[], ["--public-once", "--repeat"]]) {
		const r = spawnSync(process.execPath, [script, ...args], {
			encoding: "utf8",
			env: { STOP_DELIVERY_BUNDLE: "/nonexistent" },
		});
		expect(r.status).toBe(1);
		expect(JSON.parse(r.stdout)).toEqual({
			status: "FAILED",
			code: "INVALID_COMMAND",
		});
	}
});
