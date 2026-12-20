import {
	ABC_REHEARSAL_ID,
	checkActivationProofs,
} from "./paper-abc-activation.proofs.js";
import type {
	ActivationEvent,
	ActivationSnapshot,
} from "./paper-abc-activation.types.js";
import { ABC_PILOT } from "./paper-abc-pilot.js";

export type * from "./paper-abc-activation.types.js";

export function initialPaperAbcActivation(
	restore?: NonNullable<ActivationSnapshot["seal"]>,
): ActivationSnapshot {
	return {
		state: restore ? "recovering" : "idle",
		code: restore ? "INIT_UNKNOWN" : "DISABLED",
		effect: "NONE",
		now: 0,
		seal: restore ? { ...restore } : null,
	};
}

/** This controller cannot select a real run, transport or journal. */
export function resolvePaperAbcActivation({
	previous,
	event,
	now,
}: {
	previous: ActivationSnapshot;
	event: ActivationEvent;
	now: number;
}): ActivationSnapshot {
	const { state, seal } = previous;
	const quiet: ActivationSnapshot = { ...previous, effect: "NONE" };
	const move = (
		state: ActivationSnapshot["state"],
		code: ActivationSnapshot["code"],
		effect: ActivationSnapshot["effect"] = "NONE",
	): ActivationSnapshot => ({ state, code, effect, now, seal });
	if (state === "ended") return quiet;
	// STOP must not depend on clock validity, an approved dossier or a successful bootstrap.
	if (event.type === "STOP")
		return {
			...quiet,
			state: "halted",
			code: "STOP_PENDING",
			effect: "PERSIST_STOP",
		};
	if (event.type === "STOP_RESULT" && previous.code === "STOP_PENDING")
		return {
			...quiet,
			code: event.durable ? "STOPPED" : "STORAGE_UNAVAILABLE",
		};
	if (state === "failed" || state === "halted") {
		if (
			event.type === "RESET" &&
			event.human === true &&
			event.reconciled === true &&
			previous.code !== "STORAGE_UNAVAILABLE" &&
			previous.code !== "STOP_PENDING"
		)
			return { ...initialPaperAbcActivation(), now: previous.now };
		return quiet;
	}
	if (
		!Number.isSafeInteger(now) ||
		now < previous.now ||
		now > 8640000000000000
	)
		return { ...quiet, state: "failed", code: "INVALID_CONFIG" };
	if (
		(event.type === "PREPARE" && state === "idle") ||
		(event.type === "RECHECK" && state === "blocked")
	)
		return move("checking", "CHECKING", "READ_PROOFS");
	if (event.type === "ARM") {
		if (
			state !== "ready" ||
			!seal ||
			event.runId !== ABC_REHEARSAL_ID ||
			event.human !== true ||
			event.key !== seal.key
		)
			return move(state, "NOT_AUTHORIZED");
		if (now >= ABC_PILOT.startAt || now >= seal.expiresAt)
			return move("blocked", "EXPIRED");
		return move("rechecking", "CHECKING", "READ_PROOFS");
	}
	if (
		event.type === "CHECKED" &&
		(state === "checking" || state === "rechecking")
	) {
		if (!event.dossier) return move("blocked", "MISSING_EVIDENCE");
		const checked = checkActivationProofs(event.dossier, now);
		if (typeof checked === "string")
			return move(checked === "INVALID_CONFIG" ? "failed" : "blocked", checked);
		if (state === "checking") {
			if (seal && checked.verifiedAt <= seal.verifiedAt)
				return move("blocked", "MISSING_EVIDENCE");
			return { ...move("ready", "READY"), seal: checked };
		}
		if (
			!seal ||
			checked.key !== seal.key ||
			checked.verifiedAt !== seal.verifiedAt ||
			checked.expiresAt !== seal.expiresAt
		)
			return move("blocked", "MISSING_EVIDENCE");
		return move("initializing", "CHECKING", "INIT_ONCE");
	}
	if (event.type === "INITIALIZED" && state === "initializing") {
		const code = event.result;
		switch (code) {
			case "INIT_OK":
				return move("waiting", code);
			case "INIT_UNKNOWN":
				return move("recovering", code, "READ_CONTROL");
			case "STOPPED":
			case "CONFLICT":
				return move("halted", code);
			case "INVALID_CONFIG":
				return move("failed", code);
			default:
				return move("blocked", code);
		}
	}
	if (state === "recovering") {
		if (event.type === "RECOVER")
			return move("recovering", "INIT_UNKNOWN", "READ_CONTROL");
		if (event.type === "CONTROL") {
			switch (event.result) {
				case "ENDED":
					return move("ended", "ENDED");
				case "FAILED":
					return move("failed", "FAILED");
				case "MATCH":
					return move("waiting", "RECOVERED");
				case "UNAVAILABLE":
					return move("recovering", "STORAGE_UNAVAILABLE");
				case "EMPTY":
					return move("blocked", "MISSING_EVIDENCE");
				case "STOPPED":
					return move("halted", "STOPPED");
				default:
					return move("halted", "CONFLICT");
			}
		}
	}
	if (event.type === "TICK" && state === "waiting" && seal)
		return move("ticking", "FETCH_DUE", "RUN_TICK");
	if (event.type === "TICK_RESULT" && state === "ticking") {
		const { code, ended } = event.result;
		switch (code) {
			case "FAILED":
			case "ARM_FAILED":
			case "TIMEOUT":
				return move("failed", code);
			case "HALTED":
			case "CONFLICT":
			case "STOPPED":
			case "INVALID_GRID":
			case "LAG_LIMIT":
				return move("halted", code);
			case "ENDED":
				return move("ended", code);
			case "COMMIT_OK":
			case "DUPLICATE":
				return move(ended ? "ended" : "waiting", code);
			case "BUSY":
			case "WAIT":
			case "SOURCE_UNAVAILABLE":
			case "STORAGE_UNAVAILABLE":
				return move("waiting", code);
			default:
				return move("halted", "CONFLICT");
		}
	}
	return quiet;
}
