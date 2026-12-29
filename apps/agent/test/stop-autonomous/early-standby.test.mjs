import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
	buildEarlyStandby,
	earlyTriggerConfig,
	verifyEarlyStandby,
	verifyStandbyOutput,
} from "./early-standby.mjs";

const actions = ["SET_TEST_CRON", "CLEAR_TEST_CRON"];
it("I3: fixed private target, single remote test date or explicit empty list, no implicit action", () => {
	for (const action of actions) {
		const config = earlyTriggerConfig(action);
		expect(config).toStrictEqual({
			name: "dodash-paper-autonomous-control",
			compatibility_date: "2026-12-22",
			workers_dev: false,
			preview_urls: false,
			triggers: { crons: action === actions[0] ? ["17 4 19 6 *"] : [] },
		});
		config.triggers.crons.push("* * * * *");
		expect(earlyTriggerConfig(action).triggers.crons).not.toContain(
			"* * * * *",
		);
	}
	for (const action of [
		undefined,
		null,
		false,
		"",
		"ARM",
		"dodash-paper-autonomous",
		[actions[0]],
	])
		expect(() => earlyTriggerConfig(action)).toThrow("INVALID_PROFILE");
});

// Local toolchain test. No remote diff, account, profile, credentials or deploy.
it.runIf(process.env.PAPER_EARLY_CROSS_CHECK === "1")(
	"I2/I3: both real dry builds match, substitutions fail, omitted schedules differ from clear",
	async () => {
		const root = await mkdtemp(join(tmpdir(), "control-rest-"));
		try {
			const dir = join(root, "standby");
			const info = await buildEarlyStandby(dir);
			expect(info.mapHash).toBeNull();
			await expect(buildEarlyStandby(dir)).rejects.toMatchObject({
				code: "EEXIST",
			});
			const read = (file) => readFile(join(dir, file), "utf8");
			const out = ".cloudflare/output/v1/workers/default";
			const mainModule = "early-control-rest.js";
			for (const id of ["a", "b"]) {
				const worker = JSON.parse(
					await read(`${id}/${out}/worker.config.json`),
				);
				const code = await read(`${id}/${out}/bundle/${mainModule}`);
				const result = { worker, container: null, mainModule, code };
				verifyEarlyStandby(result);
				for (const patch of [
					{ code: `${code}\nfetch('https://invalid.invalid')` },
					{ container: {} },
					{ mainModule: "early-control.js" },
					{ worker: { ...worker, workersDev: true } },
					{ worker: { ...worker, name: "dodash-paper-autonomous" } },
					{
						worker: {
							...worker,
							env: { ...worker.env, OWNER: { type: "worker" } },
						},
					},
					{ worker: { ...worker, exports: {} } },
					{
						worker: {
							...worker,
							triggers: [{ type: "scheduled", schedule: "* * * * *" }],
						},
					},
				])
					expect(() => verifyEarlyStandby({ ...result, ...patch })).toThrow(
						"BUILD_MISMATCH",
					);
			}
			await writeFile(join(dir, "a/.cloudflare/output/v1/extra.json"), "{}");
			await writeFile(join(dir, "b/.cloudflare/output/v1/config.json"), "{}");
			for (const id of ["a", "b"])
				await expect(verifyStandbyOutput(join(dir, id))).rejects.toThrow(
					"BUILD_MISMATCH",
				);
			const omitted = earlyTriggerConfig(actions[1]);
			delete omitted.triggers;
			await writeFile(join(dir, "OMITTED.json"), JSON.stringify(omitted), {
				flag: "wx",
			});
			for (const action of [...actions, "OMITTED"]) {
				const file = `${action}.json`;
				if (action !== "OMITTED")
					expect(JSON.parse(await read(file))).toStrictEqual(
						earlyTriggerConfig(action),
					);
				const { stdout, stderr } = await promisify(execFile)(
					join(import.meta.dirname, "../../node_modules/.bin/wrangler"),
					["triggers", "deploy", "--dry-run", "--config", file],
					{
						cwd: dir,
						env: {
							PATH: process.env.PATH,
							HOME: root,
							CI: "1",
							NO_COLOR: "1",
							WRANGLER_SEND_METRICS: "false",
						},
						timeout: 20000,
					},
				);
				const log = stdout + stderr;
				expect(log).toContain("--dry-run: no changes will be made");
				if (action === "OMITTED") expect(log).toContain("No targets to deploy");
				else
					expect(log.match(/schedule: .*/g)).toEqual([
						action === actions[0]
							? "schedule: 17 4 19 6 *"
							: "schedule: remove all",
					]);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
	180000,
);
