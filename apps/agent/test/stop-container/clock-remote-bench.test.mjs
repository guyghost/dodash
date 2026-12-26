import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { reconstructClockRemote } from "./clock-remote-bench.mjs";
import { readClockRemoteSnapshot } from "./clock-remote-export.mjs";

vi.mock("./clock-remote-export.mjs", () => ({
	readClockRemoteSnapshot: vi.fn(),
}));
const cli = join(import.meta.dirname, "clock-remote-bench.mjs");
const exec = promisify(execFile);

it("V2: refuses a repeated file, extra flags or an incomplete snapshot without disclosing paths", async () => {
	const dir = await mkdtemp(join(tmpdir(), "clock-remote-refused-"));
	try {
		const [target, a, b, out] = ["target", "first", "second", "output"].map(
			(s) => join(dir, s),
		);
		for (const path of [target, a, b])
			await writeFile(path, "{}", { mode: 0o600 });
		for (const [args, code] of [
			[[target, a, a, out], "UNVERIFIED"],
			[[target, a, b, out, "--live"], "REFUSED"],
			[["--checkpoint", target, a, a, out], "UNVERIFIED"],
			[[target, a, b, out, "--checkpoint"], "REFUSED"],
			[["--checkpoint", "--checkpoint", target, a, b, out], "REFUSED"],
			[[target, a, b, out], "INVALID_PROOF"],
		]) {
			await expect(
				exec(process.execPath, ["--no-warnings", cli, ...args], { env: {} }),
			).rejects.toMatchObject({ code: 1, stdout: "", stderr: `${code}\n` });
		}
		expect((await readdir(dir)).sort()).toEqual(["first", "second", "target"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);

it("V2: both snapshots must match the independent release identity before replay", async () => {
	const dir = await mkdtemp(join(tmpdir(), "clock-remote-identity-"));
	try {
		const [target, a, b, out] = ["target", "first", "second", "output"].map(
			(s) => join(dir, s),
		);
		const state = {
			at: Date.UTC(2026, 11, 26),
			version: "71c99bdf-33c9-479e-bc7c-de47b29287c9",
			image: `sha256:${"a".repeat(64)}`,
		};
		for (const path of [target, a, b])
			await writeFile(path, JSON.stringify(state), { mode: 0o600 });
		for (const key of Object.keys(state)) {
			vi.mocked(readClockRemoteSnapshot)
				.mockResolvedValueOnce({ state })
				.mockResolvedValueOnce({ state: { ...state, [key]: null } });
			await expect(reconstructClockRemote(target, a, b, out)).rejects.toThrow(
				"MISMATCH",
			);
		}
		expect((await readdir(dir)).sort()).toEqual(["first", "second", "target"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
