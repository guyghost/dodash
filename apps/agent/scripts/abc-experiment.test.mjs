import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { ABC_EXPERIMENT, ABC_EXPERIMENT_LOCAL_ID } from "@dodash/models";
import { expect, it, onTestFinished } from "vitest";
import { readExperimentReport } from "../test/abc-experiment/report.ts";
import { ExperimentStorage } from "../test/abc-experiment/storage.ts";

const command = fileURLToPath(new URL("./abc-experiment.mjs", import.meta.url));
function setup() {
	const dir = mkdtempSync(join(tmpdir(), "abc-local-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "simulation.sqlite");
	const guard = join(dir, "offline.mjs");
	writeFileSync(guard, "globalThis.fetch=()=>process.exit(66)");
	function run(code, ...args) {
		const p = spawnSync(
			process.execPath,
			["--import", guard, command, ...args],
			{ encoding: "utf8", timeout: 180000 },
		);
		expect(p.status, p.stderr).toBe(code);
		expect(p.stdout).not.toContain(dir);
		return JSON.parse(p.stdout);
	}
	return { file, run };
}
it("V4: offline diagnostic cannot arm or accept evidence", () => {
	const { run } = setup();
	expect(run(2, "prepare")).toMatchObject({
		scope: "OFFLINE_PREFLIGHT",
		runId: ABC_EXPERIMENT.runId,
		arm: "NOT_AUTHORIZED",
		candidateSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
		volumes: { posts: 8064 },
	});
	expect(run(1, "prepare", "--approve").status).toBe("INVALID_ARGUMENTS");
	expect(run(1, "arm").status).toBe("INVALID_ARGUMENTS");
});
it("V4: no file creation, overwrite, foreign schema, symlink or invalid day", () => {
	const { file, run } = setup();
	expect(run(1, "report", file, "1").status).toBe("INVALID");
	expect(existsSync(file)).toBe(false);
	const db = new DatabaseSync(file);
	db.exec("CREATE TABLE foreign_table(i INTEGER)");
	db.close();
	const initial = readFileSync(file);
	expect(run(1, "report", file, "7").status).toBe("INVALID");
	expect(run(1, "simulate", file).status).toBe("DESTINATION_EXISTS");
	expect(run(1, "report", file, "8").status).toBe("INVALID_ARGUMENTS");
	const link = `${file}.sqlite`;
	symlinkSync(file, link);
	expect(run(1, "report", link, "1").status).toBe("INVALID");
	expect(readFileSync(file)).toEqual(initial);
}, 15000);
it("V4: unsealed day yields no partial financials", () => {
	const { file, run } = setup();
	const db = new DatabaseSync(file);
	const storage = new ExperimentStorage(db);
	storage.initialize(() => ABC_EXPERIMENT.startAt - 1);
	db.close();
	expect(run(2, "report", file, "1")).toEqual({
		scope: "LOCAL_SIMULATION",
		runId: ABC_EXPERIMENT_LOCAL_ID,
		status: "INCOMPLETE",
	});
});
it.runIf(process.env.ABC_EXPERIMENT_WEEK === "1")(
	"V4: complete exclusive offline simulation and unchanged J1/J7 SQLite projections",
	() => {
		const { file, run } = setup();
		expect(run(0, "simulate", file)).toMatchObject({
			scope: "LOCAL_SIMULATION",
			runId: ABC_EXPERIMENT_LOCAL_ID,
			status: "SIMULATED",
			state: "ended",
			cursor: 2016,
			posts: 8064,
		});
		const digest = () =>
			createHash("sha256").update(readFileSync(file)).digest("hex");
		const before = digest();
		const db = new DatabaseSync(file, { readOnly: true });
		try {
			const storage = new ExperimentStorage(db);
			for (const day of [1, 7])
				expect(run(0, "report", file, String(day))).toEqual({
					scope: "LOCAL_SIMULATION",
					runId: ABC_EXPERIMENT_LOCAL_ID,
					...readExperimentReport(storage, day),
				});
		} finally {
			db.close();
		}
		expect(digest()).toBe(before);
	},
	210000,
);
