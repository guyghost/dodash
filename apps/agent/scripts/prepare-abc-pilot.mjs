// Read-only inventory. This is not a deployment or authorization entry point.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
	ABC_PILOT,
	paperAbcPilotMachine,
	paperAbcPilotRequests,
	pilotCandidate,
} from "@dodash/models";
import { createActor } from "xstate";

if (process.argv.length !== 2) throw Error("NO_ARGUMENTS_ALLOWED");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const oracle = readFileSync(
	new URL("../test/abc-endurance/oracle.json", import.meta.url),
);
if (sha(oracle) !== ABC_PILOT.oracleSha256) throw Error("ORACLE_MISMATCH");
const actor = createActor(paperAbcPilotMachine, { input: ABC_PILOT }).start();
try {
	actor.send({ type: "PREPARE", now: Date.now() });
	const result = actor.getSnapshot().context.result;
	console.log(
		JSON.stringify(
			{
				scope: "OFFLINE_ONLY",
				candidateSha256: sha(pilotCandidate),
				candidate: ABC_PILOT,
				firstRequests: paperAbcPilotRequests(0),
				result,
			},
			null,
			2,
		),
	);
	// A shell automation must not treat a printed candidate as clearance.
	process.exitCode = result.state === "blocked" ? 2 : 1;
} finally {
	actor.stop();
}
