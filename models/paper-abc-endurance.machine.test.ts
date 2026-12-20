import { expect, it } from "vitest";
import { createActor } from "xstate";
import type {
	EnduranceEvent,
	EnduranceEvidence,
	EnduranceManifest,
	EnduranceState,
} from "./paper-abc-endurance.js";
import {
	paperAbcEnduranceMachine,
	stepPaperAbcEndurance,
} from "./paper-abc-endurance.machine.js";

const issuedAt = Date.UTC(2026, 11, 20);
const hashes = Array.from({ length: 144 }, (_, i) =>
	(i + 1).toString(16).padStart(64, "0"),
);
const manifest: EnduranceManifest = {
	runId: "ABC-ENDURANCE-v1",
	version: "test-1",
	preflight: true,
	hashes,
	issuedAt,
	expiresAt: issuedAt + 2700000,
};
const base: EnduranceEvidence = {
	authorized: true,
	cursor: 0,
	attempts: 0,
	dbBytes: 42,
	rowsWritten: 0,
	elapsedMs: 1,
};
function step(
	state: EnduranceState,
	event: EnduranceEvent,
	evidence = base,
	now = issuedAt,
) {
	return stepPaperAbcEndurance({ state, event, evidence, manifest, now });
}

it("V2 — même séquence synchrone à chaud et à froid : 48, pause 72, réconciliation 96, STOP et refus après 144", () => {
	const actor = createActor(paperAbcEnduranceMachine, {
		input: manifest,
	}).start();
	let state: EnduranceState = "idle",
		attempts = 0,
		cursor = 0,
		now = issuedAt,
		interrupted48 = false,
		reconciled96 = false;
	let pausedAt: number | undefined;
	function send(event: EnduranceEvent, patch: Partial<EnduranceEvidence> = {}) {
		const evidence = {
			...base,
			attempts,
			cursor,
			interrupted48,
			reconciled96,
			...(pausedAt !== undefined && { pausedAt }),
			...patch,
		};
		const cold = step(state, event, evidence, now);
		actor.send({ type: event, evidence, now });
		const snapshot = actor.getSnapshot();
		expect(snapshot.context.result).toEqual(cold);
		expect(snapshot.value).toBe(cold.state);
		state = cold.state;
		return cold;
	}
	expect(send("PREFLIGHT").state).toBe("checking");
	expect(send("READY").state).toBe("waiting");
	for (let invocation = 1; invocation <= 145; invocation++) {
		expect(send("VERIFY").effect).toBe("ADMIT");
		attempts++;
		const proof: Partial<EnduranceEvidence> = cursor
			? { proof: "PRESENT", hash: hashes[cursor - 1]! }
			: { proof: "ABSENT" };
		expect(send("DUE", proof).effect).toBe("RUN");
		expect(send("STAGED").effect).toBe("COMPARE");
		const revision = cursor + 1;
		const prepared = { revision, hash: hashes[cursor]! };
		const decision = send("MATCH", prepared);
		if (revision === 48 && !interrupted48) {
			expect(decision).toEqual({
				state: "waiting",
				code: "INTERRUPTED",
				effect: "INTERRUPT",
			});
			interrupted48 = true;
			continue;
		}
		expect(decision.effect).toBe("COMMIT");
		if (revision === 96)
			expect(send("COMMIT_UNKNOWN", prepared).effect).toBe("READ");
		cursor++;
		expect(send("COMMITTED", { ...prepared, proof: "PRESENT" }).state).toBe(
			cursor === 144 ? "draining" : "waiting",
		);
		if (cursor === 72) {
			pausedAt = now;
			now += 90000;
		}
		if (cursor === 96) reconciled96 = true;
	}
	expect(cursor).toBe(144);
	const final = { hash: hashes[143]!, proof: "PRESENT" as const };
	attempts++;
	expect(send("STOP", final)).toEqual({
		state: "stopped",
		code: "STOP",
		effect: "STOP",
	});
	expect(send("VERIFY", { ...final, stopped: true })).toEqual({
		state: "completed",
		code: "COMPLETED",
		effect: "NONE",
	});
	expect(send("VERIFY").effect).toBe("NONE");
	expect(send("CLEANUP_UNVERIFIED").code).toBe("CLEANUP_UNVERIFIED");
	actor.stop();
});

it("V2 — concurrent BUSY, opérateur prioritaire pendant le calcul et à la dernière garde", () => {
	expect(step("waiting", "VERIFY", { ...base, busy: true })).toEqual({
		state: "waiting",
		code: "BUSY",
		effect: "NONE",
	});
	for (const state of [
		"recovering",
		"running",
		"comparing",
		"committing",
	] as const) {
		expect(step(state, "VERIFY")).toEqual({
			state,
			code: "BUSY",
			effect: "NONE",
		});
		expect(step(state, "OPERATOR_STOP").state).toBe("halted");
	}
	const staged = { ...base, attempts: 1, revision: 1, hash: hashes[0]! };
	expect(step("comparing", "MATCH", { ...staged, stopped: true }).code).toBe(
		"OPERATOR_STOP",
	);
	expect(step("comparing", "MATCH", staged, manifest.expiresAt).code).toBe(
		"EXPIRED",
	);
	expect(step("comparing", "MATCH", { ...staged, hash: hashes[1]! })).toEqual({
		state: "halted",
		code: "MISMATCH",
		effect: "NONE",
	});
});

it("V2 — tentatives non remboursées après 48, absence et présence rapprochées sans nouvelle écriture", () => {
	const e = {
		...base,
		cursor: 47,
		attempts: 48,
		interrupted48: true,
		hash: hashes[46]!,
		proof: "PRESENT" as const,
	};
	expect(step("recovering", "DUE", e).code).toBe("CONFLICT");
	expect(step("recovering", "DUE", { ...e, attempts: 49 }).effect).toBe("RUN");
	const lost = {
		...e,
		cursor: 96,
		attempts: 97,
		hash: hashes[95]!,
		revision: 96,
	};
	expect(step("committing", "COMMITTED", lost).code).toBe("CONFLICT");
	expect(step("recovering", "COMMITTED", lost).code).toBe("COMMITTED");
	expect(step("recovering", "DUE", { ...lost, attempts: 98 }).code).toBe(
		"CONFLICT",
	);
	expect(
		step("recovering", "DUE", { ...lost, attempts: 98, reconciled96: true })
			.effect,
	).toBe("RUN");
});

it("V2 — preuve fragmentaire, lecture impossible, interdiction de RESET ou ARM à distance", () => {
	for (const event of [
		"STORAGE_UNAVAILABLE",
		"RUNTIME_ERROR",
		"CONFLICT",
	] as const) {
		const terminal = step("recovering", event);
		expect(terminal.state).toBe(event === "CONFLICT" ? "halted" : "failed");
		for (const command of ["VERIFY", "READY", "RESET", "ARM"]) {
			expect(step(terminal.state, command as EnduranceEvent)).toMatchObject({
				state: terminal.state,
				effect: "NONE",
			});
		}
	}
	const stopped = {
		...base,
		cursor: 144,
		attempts: 146,
		interrupted48: true,
		reconciled96: true,
		stopped: true,
		proof: "PRESENT" as const,
		hash: hashes[143]!,
	};
	for (const change of [
		{ cursor: 143 },
		{ proof: "ABSENT" as const },
		{ stopped: false },
		{ hash: hashes[142]! },
	])
		expect(step("stopped", "VERIFY", { ...stopped, ...change }).code).toBe(
			"CONFLICT",
		);
});
