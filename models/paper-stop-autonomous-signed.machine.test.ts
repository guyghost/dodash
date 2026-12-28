import { expect, it } from "vitest";
import {
	closed,
	confirmed,
	finished,
	inspected,
	recovered,
} from "./paper-stop-autonomous-signed.fixture.js";
import {
	type AutonomousSignedDayEvent as Event,
	initialAutonomousSignedDay,
	resolveAutonomousSignedDay,
} from "./paper-stop-autonomous-signed.js";
import { createAutonomousSignedDayActor } from "./paper-stop-autonomous-signed.machine.js";

function parity(events: Event[]) {
	const actor = createAutonomousSignedDayActor().start();
	let s = initialAutonomousSignedDay();
	for (const e of events) {
		s = resolveAutonomousSignedDay(s, e);
		actor.send(e);
		expect(actor.getSnapshot().context.control).toEqual(s);
		expect(actor.getSnapshot().value).toBe(s.phase);
	}
	actor.stop();
	return s;
}
it("matches the reducer from admission through 288 publications, sale and confirmed cleanup", () => {
	expect(
		parity([inspected, confirmed, finished, closed, confirmed]),
	).toMatchObject({
		phase: "ended",
		code: "COMPLETE",
		economicGeneration: 290,
		summary: { publications: 288, decisions: 1152, sales: 1 },
	});
});
it("matches owner transfer, independent veto and late signals", () => {
	expect(
		parity([
			inspected,
			confirmed,
			recovered,
			{ type: "STOP", now: recovered.now },
			finished,
		]),
	).toMatchObject({ phase: "halted", code: "STOP", owner: "replacement" });
	expect(
		parity([inspected, confirmed, finished, { ...closed, closed: false }]),
	).toMatchObject({ phase: "failed" });
});
