import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	autonomousPolicy,
	createPaperStopAutonomousReleaseActor,
	inspectPaperStopAutonomousRelease,
	STOP_DAY,
} from "@dodash/models";
import { createAutonomousReleaseAdmission } from "./paper-stop-autonomous-release-admission.mjs";
import {
	isAutonomousReleaseProof,
	verifyAutonomousReleaseProof,
} from "./paper-stop-autonomous-release-proof.mjs";

// Reserved for the private verifier after an observed deployment. The trusted
// caller supplies roles and independent network observations once. The packet
// cannot override these, the release identity, clock or qualification. No ARM API.
export function inspectAutonomousRelease(
	actor,
	qualification,
	trust,
	observed,
) {
	const current = () => actor.getSnapshot().context.control;
	const { generation, workerVersion, candidate, status } = current();
	if (status !== "dormant" || !isAutonomousReleaseProof(qualification))
		throw Error("INVALID_CONFIG");
	const verifier = createAutonomousReleaseAdmission(trust, observed);
	return Object.freeze({
		challenge: verifier.challenge,
		inspect({ command, signatures, proofs } = {}) {
			const now = Date.now();
			if (
				current().generation !== generation ||
				current().status !== "dormant" ||
				actor.getSnapshot().status !== "active"
			)
				throw Error("INVALID_CONFIG");
			const proof = verifier.inspect({
				command,
				signatures,
				proofs,
				qualification,
				candidate,
				workerVersion,
				now,
			});
			actor.send({ type: "INSPECT", proof, generation, now });
			return inspectPaperStopAutonomousRelease(current(), Date.now());
		},
	});
}

// Diagnostics only. The CLI has no input for a Worker version, an approval,
// keys, a parsed qualification, a deployment receipt or a launch command.
export async function prepareAutonomousRelease(args) {
	const [mode, first, second, target, directory] = args;
	const actor = createPaperStopAutonomousReleaseActor().start();
	const state = () => actor.getSnapshot().context.control;
	const send = (event) =>
		actor.send({ ...event, generation: state().generation, now: Date.now() });
	let proof, artifacts;
	try {
		if (mode === "prepare" && args.length === 1)
			send({ type: "PREPARE", candidate: null });
		else if (
			mode === "stage" &&
			args.length === 5 &&
			args
				.slice(1)
				.every((p) => typeof p === "string" && p && !p.startsWith("-"))
		) {
			const dir = resolve(directory);
			await mkdir(dir, { mode: 0o700 });
			proof = await verifyAutonomousReleaseProof({
				first,
				second,
				target,
				dir: join(dir, "replay"),
			});
			if (!isAutonomousReleaseProof(proof)) {
				if (proof.verdict === "MISMATCH")
					send({ type: "FAIL", code: "MISMATCH" });
				else send({ type: "PREPARE", candidate: null });
			} else if (Date.now() >= STOP_DAY.startAt)
				send({ type: "FAIL", code: "EXPIRED" });
			else {
				const { buildAutonomousStage } = await import(
					"../test/stop-autonomous/stage.mjs"
				);
				artifacts = await buildAutonomousStage(dir);
				const { image, codeHash, configHash } = artifacts.stage;
				send({
					type: "PREPARE",
					candidate: {
						mode: "DAY",
						run: "PAPER-C-20270131-v1",
						policy: autonomousPolicy,
						startAt: STOP_DAY.startAt,
						image,
						codeHash,
						configHash,
					},
				});
				send({ type: "QUALIFICATION", proof });
				if (state().status === "qualified")
					send({ type: "STAGED", proof: artifacts.stage });
			}
		} else send({ type: "FAIL", code: "INVALID_CONFIG" });
	} catch (error) {
		if (error.message === "UNCERTAIN") send({ type: "UNCERTAIN" });
		else
			send({
				type: "FAIL",
				code: error.code === "EEXIST" ? "INVALID_CONFIG" : "INVALID_PROOF",
			});
	} finally {
		actor.stop();
	}
	const report = inspectPaperStopAutonomousRelease(state(), Date.now());
	return {
		protocol: "P2.1z2",
		...report,
		arm: "NOT_AUTHORIZED",
		exclusiveWith: STOP_DAY.runId,
		qualification: proof?.verdict ?? "UNVERIFIED",
		remoteHash: proof?.remoteHash ?? null,
		workerVersion: state().workerVersion,
		...(report.status === "staged" ? artifacts : {}),
	};
}
if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	const diagnostic = await prepareAutonomousRelease(process.argv.slice(2));
	console.log(JSON.stringify(diagnostic, null, 2));
	process.exitCode = diagnostic.status === "staged" ? 0 : 2;
}
