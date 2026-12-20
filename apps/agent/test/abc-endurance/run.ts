import {
	type EnduranceEvent,
	type EnduranceEvidence,
	type EnduranceManifest,
	type EnduranceState,
	ABC_ENDURANCE as limits,
	stepPaperAbcEndurance,
} from "@dodash/models";
import { EnduranceGuard, type EnduranceStorage } from "./guard.js";
import oracle from "./oracle.json" with { type: "json" };
import { hashCanonical } from "./proof.js";
import { runEnduranceWake, type WakeOptions } from "./wake.js";

const hashes = oracle.proofs.map(hashCanonical);
export function manifestFor(
	version: string,
	expiresAt: number,
	preflight: boolean,
): EnduranceManifest {
	return {
		runId: limits.runId,
		version,
		hashes,
		issuedAt: expiresAt - limits.maxDurationMs,
		expiresAt,
		preflight,
	};
}
// A fresh machine snapshot per transition. No clock, index, price or proof from HTTP.
export async function runEndurance(
	storage: EnduranceStorage,
	manifest: EnduranceManifest,
	now: () => number,
	compute?: WakeOptions["compute"],
) {
	const start = now();
	const initial = {
		authorized: true,
		attempts: 0,
		dbBytes: 0,
		rowsWritten: 0,
		elapsedMs: 0,
		cursor: 0,
	};
	let state: EnduranceState = "idle";
	function send(event: EnduranceEvent, evidence: EnduranceEvidence) {
		const result = stepPaperAbcEndurance({
			state,
			manifest,
			event,
			evidence,
			now: now(),
		});
		state = result.state;
		return result;
	}
	if (
		send("PREFLIGHT", initial).state !== "checking" ||
		send("READY", initial).state !== "waiting"
	)
		throw Error("INVALID_CONFIG");
	const guard = new EnduranceGuard(
		storage,
		manifest.version,
		manifest.expiresAt,
		now,
	);
	const admission = guard.reserve();
	if (admission.code !== "DUE") throw Error(admission.code);
	const { attempt, cursor, retry48, previousState, pausedAt } = admission;
	state = previousState;
	const evidence = (
		patch: Partial<EnduranceEvidence> = {},
	): EnduranceEvidence => {
		const m = guard.metrics();
		return {
			authorized: true,
			attempts: attempt,
			cursor,
			elapsedMs: now() - start,
			rowsWritten: m.totalRowsWritten,
			dbBytes: m.databaseBytes,
			interrupted48: cursor >= limits.interruptAt || retry48,
			reconciled96: cursor >= limits.unknownAt,
			...(pausedAt === undefined ? {} : { pausedAt }),
			...(cursor
				? { proof: "PRESENT" as const, hash: hashes[cursor - 1]! }
				: {}),
			...patch,
		};
	};
	const fails = (
		event:
			| "MISMATCH"
			| "CONFLICT"
			| "RUNTIME_ERROR"
			| "STORAGE_UNAVAILABLE"
			| "BUDGET_LIMIT",
	): never => {
		const failed = send(event, initial);
		guard.finish(failed.state === "halted" ? "halted" : "failed");
		throw Error(event);
	};
	const action =
		previousState === "stopped"
			? "VERIFY_STOP"
			: previousState === "draining"
				? "STOP"
				: "STEP";
	if (action === "STEP") {
		if (
			send("VERIFY", evidence({ attempts: attempt - 1 })).effect !== "ADMIT" ||
			send("DUE", evidence()).effect !== "RUN"
		)
			return fails("CONFLICT");
	} else if (action === "STOP" && send("STOP", evidence()).effect !== "STOP")
		return fails("CONFLICT");
	const interrupt48 = cursor + 1 === limits.interruptAt && !retry48;
	const wake = await runEnduranceWake(guard.journal, {
		action,
		interrupt48,
		...(compute ? { compute } : {}),
		beforeCommit(hash) {
			if (send("STAGED", evidence()).effect !== "COMPARE") return false;
			const decision = send("MATCH", evidence({ hash, revision: cursor + 1 }));
			if (guard.check() !== "DUE") return false;
			if (interrupt48)
				return decision.effect === "INTERRUPT" && guard.interrupt48();
			return decision.effect === "COMMIT";
		},
	});
	const proof = {
		cursor: wake.cursor,
		revision: wake.cursor,
		hash: wake.proofHash,
		proof: "PRESENT" as const,
	};
	switch (wake.code) {
		case "INTERRUPTED":
			if (!interrupt48 || wake.cursor !== cursor || state !== "waiting")
				return fails("CONFLICT");
			break;
		case "RECONCILED":
		case "COMMITTED": {
			if (
				wake.cursor !== cursor + 1 ||
				interrupt48 ||
				(wake.code === "RECONCILED") !== (wake.cursor === limits.unknownAt)
			)
				return fails("CONFLICT");
			if (
				wake.code === "RECONCILED" &&
				send("COMMIT_UNKNOWN", evidence()).effect !== "READ"
			)
				return fails("CONFLICT");
			if (send("COMMITTED", evidence(proof)).code !== "COMMITTED")
				return fails("CONFLICT");
			break;
		}
		case "STOPPED":
			if (action !== "STOP") return fails("CONFLICT");
			break;
		case "VERIFIED_STOP":
			if (
				action !== "VERIFY_STOP" ||
				send(
					"VERIFY",
					evidence({ ...proof, stopped: true, attempts: attempt - 1 }),
				).state !== "completed"
			)
				return fails("CONFLICT");
			break;
		default:
			return fails(wake.code);
	}
	const final: EnduranceState = state as EnduranceState;
	if (
		final !== "waiting" &&
		final !== "draining" &&
		final !== "stopped" &&
		final !== "completed"
	)
		return fails("CONFLICT");
	return {
		...wake,
		version: manifest.version,
		state: final,
		...guard.finish(final),
	};
}
