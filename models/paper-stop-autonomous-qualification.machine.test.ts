import { expect, it } from "vitest";
import {
	type AutonomousQualificationEvent as Event,
	autonomousQualificationImage as image,
	initialAutonomousQualification as init,
	autonomousQualificationOwner as owner,
	resolveAutonomousQualification as step,
} from "./paper-stop-autonomous-qualification.js";
import { createAutonomousQualificationActor } from "./paper-stop-autonomous-qualification.machine.js";

const probeAt = Date.UTC(2026, 11, 30, 23, 59),
	version = "d73bc153-20b4-4a56-ba62-47dc38a5ba11",
	id = { owner, probeAt, version };
const hash = (n: number) => n.toString(16).padStart(64, "0");
function trace() {
	let at = probeAt;
	const events: Event[] = [
		{ type: "TICK", at, ...id, image, scheduledTime: probeAt },
		{ type: "START", at: ++at, alarmAt: probeAt + 360000, running: false },
		{ type: "READY", at: ++at, status: 403, bytes: 0, attempts: 1 },
	];
	const steps = [
		["CANDIDATE", 1, 1, 0, 1],
		["PUBLISH", 1, 1, 0, 1],
		["CANDIDATE", 2, 2, 1, 2],
		["PUBLISH", 2, 2, 1, 2],
		["BOOK", 3, 2, 2, 2],
		["BOOK", 3, 2, 2, 3],
		["CANDIDATE", 4, 3, 3, 4],
		["PUBLISH", 4, 3, 3, 4],
	] as const;
	let seq = 0;
	for (const [kind, generation, revision, parent, result] of steps) {
		seq++;
		const requestHash = hash(seq + 10);
		events.push(
			{
				type: "RESERVE",
				at: ++at,
				seq,
				generation,
				revision,
				kind,
				parentHash: hash(parent),
				requestHash,
			},
			{
				type: "ACK",
				at: ++at,
				seq,
				requestHash,
				responseHash: hash(seq + 20),
				bookHash: hash(result),
				sale: seq === 6,
			},
		);
		if (seq === 4)
			events.push({
				type: "RESUME",
				...id,
				at: ++at,
				generation: 3,
				bookHash: hash(2),
				root: hash(30),
			});
	}
	events.push(
		{ type: "STOP", ...id, at: ++at, root: hash(31) },
		{
			type: "CLOSED",
			at: ++at,
			running: false,
			inFlight: false,
			alarmAt: null,
		},
	);
	return events;
}
it("matches the control state and phase on every row of the complete and interrupted journals", () => {
	const events = trace();
	expect(events).toHaveLength(22);
	for (const interrupted of [null, 0, 4, 11, 16, 20, 21]) {
		const actor = createAutonomousQualificationActor().start();
		let s = init();
		const path = [...events];
		if (interrupted !== null)
			path.splice(interrupted, 0, {
				type: "ALARM",
				at: events[interrupted]!.at,
			});
		for (const e of path) {
			actor.send(JSON.parse(JSON.stringify(e)));
			s = step(s, e);
			const snap = actor.getSnapshot();
			expect(snap.value).toBe(s.phase);
			expect(snap.context.control).toEqual(s);
		}
		expect(s.phase).toBe(interrupted === null ? "ended" : "halted");
		expect(s.sales).toBe(interrupted === null || interrupted >= 16 ? 1 : 0);
		if (interrupted === null)
			expect(s).toMatchObject({
				code: "RECORDED",
				revision: 3,
				generation: 5,
				seq: 8,
				bookHash: hash(4),
				checkpointRoot: hash(30),
				stopRoot: hash(31),
			});
		actor.stop();
	}
});
