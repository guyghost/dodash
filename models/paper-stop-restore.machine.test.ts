import { expect, it } from "vitest";
import { events } from "./paper-stop-restore.fixture.js";
import {
	initialPaperStopRestore,
	resolvePaperStopRestore,
} from "./paper-stop-restore.js";
import { createPaperStopRestore } from "./paper-stop-restore.machine.js";

it("P2.1k — parité acteur/cœur et remplacement de l’acteur au seul point sûr", () => {
	let control = initialPaperStopRestore(),
		actor = createPaperStopRestore().start();
	for (const e of events) {
		if (control.status === "offline") {
			actor.stop();
			actor = createPaperStopRestore(
				JSON.parse(JSON.stringify(control)),
			).start();
			expect(actor.getSnapshot().value).toBe("offline");
		}
		actor.send(e);
		control = resolvePaperStopRestore(control, e);
		expect(actor.getSnapshot().value).toBe(control.status);
		expect(actor.getSnapshot().context.control).toEqual(control);
	}
	expect(control.status).toBe("ended");
	actor.stop();
});
it.each(["STOP", "RECOVER", "FAIL", "RESERVE_12"] as const)(
	"P2.1k — veto durable après %s en cours de calcul",
	(type) => {
		const actor = createPaperStopRestore().start();
		actor.send(events[0]);
		actor.send({ type, now: 2 });
		const prior = actor.getSnapshot().context.control;
		expect(prior.status).toBe(
			type === "STOP" || type === "RECOVER" ? "halted" : "failed",
		);
		actor.send(events[1]);
		expect(actor.getSnapshot().context.control).toBe(prior);
		actor.stop();
	},
);
