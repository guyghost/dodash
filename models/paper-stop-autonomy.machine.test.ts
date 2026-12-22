import { describe, expect, it } from "vitest";
import {
	initialPaperStopAutonomy,
	type PaperStopAutonomyEvent,
	resolvePaperStopAutonomy,
} from "./paper-stop-autonomy.js";
import { createPaperStopAutonomy } from "./paper-stop-autonomy.machine.js";
import { buildAutonomyPlan } from "./paper-stop-autonomy-plan.js";
import { STOP_DAY } from "./paper-stop-day.js";

const plan = buildAutonomyPlan([
	{
		productId: "SOL-USD",
		slotAt: STOP_DAY.firstDueAt + 15000,
		shared: true,
		revision: 1,
	},
]);
function parity() {
	const actor = createPaperStopAutonomy(plan).start();
	let control = initialPaperStopAutonomy();
	function send(event: PaperStopAutonomyEvent) {
		control = resolvePaperStopAutonomy(control, event, plan);
		actor.send(event);
		const snapshot = actor.getSnapshot();
		expect(snapshot.value).toBe(control.status);
		expect(snapshot.context.control).toEqual(control);
		return control;
	}
	send({ type: "SIMULATE", now: STOP_DAY.firstDueAt - 1 });
	return { actor, send };
}
describe("P2.1g V1 — parité acteur et cœur", () => {
	it("parcourt les 288 échéances et ne facture qu’une fois le créneau partagé", () => {
		const { actor, send } = parity();
		for (const [index, a] of plan.entries()) {
			send({ type: "RESERVE", index, now: a.sendAt });
			send({
				type: "RESULT",
				index,
				now: a.sendAt + 1,
				outcome: a.kind === "L2" ? "UNAVAILABLE" : "OK",
			});
		}
		const ended = send({ type: "FINISH", now: plan.at(-1)!.sendAt + 1 });
		expect(ended).toMatchObject({
			status: "ended",
			cursor: 1153,
			totals: { candles: 1152, reads: 1, shared: 1, ok: 1152, missing: 1 },
		});
		actor.stop();
	});
	it("conserve le veto après perte et refuse le recyclage après RESET", () => {
		const { actor, send } = parity(),
			now = plan[0]!.sendAt;
		send({ type: "RESERVE", index: 0, now });
		send({ type: "RECOVER", now });
		send({ type: "RESULT", index: 0, outcome: "OK", now });
		send({ type: "RESET", now });
		send({ type: "SIMULATE", now });
		expect(actor.getSnapshot().value).toBe("failed");
		actor.stop();
	});
});
