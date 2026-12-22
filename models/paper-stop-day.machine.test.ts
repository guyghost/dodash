import { describe, expect, it } from "vitest";
import {
	initialPaperStopDay,
	type PaperStopDayEvent,
	resolvePaperStopDay,
	STOP_DAY,
} from "./paper-stop-day.js";
import { createPaperStopDay } from "./paper-stop-day.machine.js";

const { localId: runId, startAt, intervalMs } = STOP_DAY;
const simulate = {
	type: "SIMULATE",
	runId,
	revision: 0,
	now: startAt - 1,
} as const;
function parity() {
	const actor = createPaperStopDay().start();
	let state = initialPaperStopDay();
	function send(event: PaperStopDayEvent) {
		state = resolvePaperStopDay(state, event);
		actor.send(event);
		const snapshot = actor.getSnapshot();
		expect(snapshot.context.day).toEqual(state);
		expect(snapshot.value).toBe(state.status);
		return state;
	}
	return { actor, send };
}
describe("P2.1e V1 — parité acteur et cœur", () => {
	it("suit les 288 pas à plat jusqu’à ended sans effet externe", () => {
		const { actor, send } = parity();
		send({ type: "ARM" });
		send(simulate);
		for (let revision = 1; revision <= 288; revision++) {
			const closeAt = startAt + revision * intervalMs;
			send({ type: "TICK", runId, revision, now: closeAt + 60000 });
			send({
				type: "COMMIT",
				revision,
				closeAt,
				publishedAt: closeAt + 60001,
				decisions: 4,
				reads: 0,
				shared: 0,
			});
		}
		expect(actor.getSnapshot().value).toBe("ended");
		actor.stop();
	});
	it("reflète l’arrêt, le RESET hors session et les incohérences stables", () => {
		const { actor, send } = parity();
		send(simulate);
		const stamp = { runId, revision: 1, now: STOP_DAY.firstDueAt };
		send({ ...stamp, type: "TICK" });
		send({ ...stamp, type: "RECOVER" });
		send({ ...stamp, type: "TICK" });
		send({ type: "RESET" });
		send({ ...stamp, type: "TICK" });
		send({ type: "ARM" });
		expect(actor.getSnapshot().value).toBe("failed");
		actor.stop();
	});
});
