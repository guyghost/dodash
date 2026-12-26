import { expect, it } from "vitest";
import {
	day,
	finish,
	reconcile,
	send,
} from "./paper-stop-autonomous.fixture.js";
import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
} from "./paper-stop-autonomous.js";
import { createPaperStopAutonomousActor } from "./paper-stop-autonomous.machine.js";
import type { PaperStopAutonomousEvent as Event } from "./paper-stop-autonomous.types.js";

it("matches the pure reducer through a 288-publication day without promoting or counting flat intentions as trades", () => {
	const events: Event[] = [];
	let s = day("DAY", events);
	s = send(s, finish(s), events);
	s = send(s, reconcile(s), events);
	expect(s).toMatchObject({
		status: "ended",
		code: "COMPLETE",
		owner: null,
		simulated: true,
		summary: {
			candles: 1152,
			rows: 3100,
			publications: 288,
			decisions: 1152,
			books: 0,
			sales: 0,
		},
	});
	const actor = createPaperStopAutonomousActor().start();
	let expected = initialPaperStopAutonomous();
	for (const e of events) {
		actor.send(JSON.parse(JSON.stringify(e)));
		expected = resolvePaperStopAutonomous(expected, e);
		const snap = actor.getSnapshot();
		expect(snap.value).toBe(expected.status);
		expect(snap.context.control.code).toBe(expected.code);
	}
	expect(actor.getSnapshot().context.control).toEqual(s);
	actor.stop();
});
