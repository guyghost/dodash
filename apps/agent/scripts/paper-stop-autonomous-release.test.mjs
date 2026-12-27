import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autonomousGates } from "@dodash/models";
import { expect, it } from "vitest";
import { prepareAutonomousRelease as prepare } from "./paper-stop-autonomous-release.mjs";

it("V1: diagnostic has no flags for activation, deployment, attestations or authority", async () => {
	const report = await prepare(["prepare"]);
	expect(report).toMatchObject({
		status: "idle",
		code: "DISABLED",
		workerVersion: null,
		arm: "NOT_AUTHORIZED",
		qualification: "UNVERIFIED",
	});
	expect(report.missing).toEqual([
		"CANDIDATE",
		"QUALIFICATION",
		"STAGED",
		"DEPLOYED",
		"DOSSIER",
		"CALENDAR",
		...autonomousGates,
	]);
	for (const args of [
		[],
		["ARM"],
		["prepare", "--verified"],
		["stage", "--deploy", "a", "b", "c"],
		["DEPLOYED"],
		["INSPECT", "dossier"],
		["simulate"],
	])
		expect(await prepare(args)).toMatchObject({
			status: "failed",
			code: "INVALID_CONFIG",
			arm: "NOT_AUTHORIZED",
		});
});
it("V1: missing private evidence never starts Docker or dry-run and cannot reuse a stage directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "paper-stage-"));
	try {
		const args = [
			"stage",
			...["first", "second", "target", "out"].map((x) => join(dir, x)),
		];
		const report = await prepare(args);
		expect(report).toMatchObject({
			qualification: "BLOCKED",
			workerVersion: null,
			remoteHash: null,
			arm: "NOT_AUTHORIZED",
		});
		expect(report).not.toHaveProperty("stage");
		expect(JSON.stringify(report)).not.toContain(dir);
		expect(await prepare(args)).toMatchObject({ code: "INVALID_CONFIG" });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
