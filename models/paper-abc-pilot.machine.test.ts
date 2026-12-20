import { expect, it, vi } from "vitest";
import { createActor } from "xstate";
import {
	ABC_PILOT,
	type PilotEvidence,
	pilotCandidate,
} from "./paper-abc-pilot.js";
import { paperAbcPilotMachine } from "./paper-abc-pilot.machine.js";

const now = ABC_PILOT.startAt - 5000;
it("V1: no network or mutation, offline ARM denied even when all receipts are modeled", () => {
	const network = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(Error("forbidden"));
	const input = structuredClone(ABC_PILOT);
	const actor = createActor(paperAbcPilotMachine, { input }).start();
	try {
		actor.send({ type: "PREPARE", now });
		expect(actor.getSnapshot().value).toBe("blocked");
		const blocked = actor.getSnapshot().context.result;
		expect(blocked.missing).toHaveLength(6);
		const artifactHash = "1".repeat(64);
		const evidence: PilotEvidence = {
			origin: "PRIVATE_VERIFIED",
			candidate: pilotCandidate,
			artifactHash,
			verifiedAt: now,
			expiresAt: now + 5000,
			gates: Object.fromEntries(blocked.missing.map((k) => [k, artifactHash])),
		};
		actor.send({
			type: "RECHECK",
			now,
			evidence: { ...evidence, origin: "LOCAL_TEST" },
		});
		expect(actor.getSnapshot().context.result).toEqual(blocked);
		actor.send({ type: "RECHECK", now, evidence });
		expect(actor.getSnapshot().value).toBe("ready");
		for (const type of ["ARM", "TICK"] as const) {
			actor.send({ type, now, evidence });
			expect(actor.getSnapshot().context.result).toMatchObject({
				code: "NOT_AUTHORIZED",
				effect: "NONE",
			});
		}
		expect(network).not.toHaveBeenCalled();
		expect(input).toEqual(ABC_PILOT);
	} finally {
		actor.stop();
		network.mockRestore();
	}
});
it("V1/V3: failed or stopped preparation requires explicit reconciled RESET", () => {
	for (const valid of [true, false]) {
		const actor = createActor(paperAbcPilotMachine, {
			input: ABC_PILOT,
		}).start();
		actor.send({ type: "PREPARE", now: valid ? now : -1 });
		if (valid) actor.send({ type: "STOP", now });
		const state = valid ? "halted" : "failed";
		expect(actor.getSnapshot().value).toBe(state);
		actor.send({ type: "RESET", human: true, reconciled: false, now });
		actor.send({ type: "PREPARE", now });
		expect(actor.getSnapshot().value).toBe(state);
		actor.send({ type: "RESET", human: true, reconciled: true, now });
		expect(actor.getSnapshot().value).toBe("idle");
		actor.stop();
	}
});
