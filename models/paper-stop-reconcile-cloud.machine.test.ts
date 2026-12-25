import { expect, it } from "vitest";
import { trialEvents } from "./paper-stop-reconcile-cloud.fixture.js";
import {
	initialReconciliationTrial,
	resolveReconciliationTrial,
} from "./paper-stop-reconcile-cloud.js";
import { createReconciliationTrialActor } from "./paper-stop-reconcile-cloud.machine.js";

it("V1 — l’acteur attend le troisième arrêt et suit le réducteur à chaque livraison", () => {
	const actor = createReconciliationTrialActor().start();
	let s = initialReconciliationTrial();
	const statuses = [
		"running12",
		"waiting13",
		"running13",
		"settling",
		"saved13",
		"waiting14",
		"running14",
		"saved14",
		"ended",
	];
	for (const [i, event] of trialEvents.entries()) {
		expect(s.code).not.toBe("MATCH");
		s = resolveReconciliationTrial(s, event);
		actor.send(event);
		actor.send(event);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(statuses[i]);
	}
	expect(s).toMatchObject({
		code: "MATCH",
		startedAt: null,
		boot12: trialEvents[1].bootId,
		boot13: trialEvents[3].bootId,
		boot14: trialEvents[7].bootId,
	});
	actor.stop();
});
it("V1 — aucun redémarrage après veto ou erreur", () => {
	for (const type of ["HALT", "FAIL"] as const) {
		const actor = createReconciliationTrialActor().start();
		actor.send(trialEvents[0]);
		actor.send({ type, now: trialEvents[0].now });
		for (const event of trialEvents) actor.send(event);
		expect(actor.getSnapshot().value).toBe(
			type === "HALT" ? "halted" : "failed",
		);
		actor.stop();
	}
});
