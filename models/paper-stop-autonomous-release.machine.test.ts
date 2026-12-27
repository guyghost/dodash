import { expect, it } from "vitest";
import {
	base,
	deploy,
	diagnose,
	path,
	prepare,
	qualify,
	stage,
} from "./paper-stop-autonomous-release.fixture.js";
import {
	type PaperStopAutonomousReleaseEvent as Event,
	initialPaperStopAutonomousRelease as initial,
	resolvePaperStopAutonomousRelease as step,
} from "./paper-stop-autonomous-release.js";
import { createPaperStopAutonomousReleaseActor } from "./paper-stop-autonomous-release.machine.js";

it("matches the reducer for a dry run, diagnosis, veto, reset and illegal observations", () => {
	const paths: readonly (readonly Event[])[] = [
		path,
		[prepare, qualify, stage],
		[prepare, stage, deploy],
		[
			prepare,
			{ ...base, type: "STOP" },
			qualify,
			{ ...base, type: "RESET" },
			{ ...prepare, generation: 2 },
		],
		[...path, diagnose, { ...base, type: "UNCERTAIN" }, deploy],
		[prepare, { ...base, type: "FAIL", code: "MISMATCH" }, qualify],
	];
	for (const events of paths) {
		const actor = createPaperStopAutonomousReleaseActor().start();
		let s = initial();
		for (const e of events) {
			actor.send(JSON.parse(JSON.stringify(e)));
			s = step(s, e);
			expect(actor.getSnapshot().value).toBe(s.status);
			expect(actor.getSnapshot().context.control).toEqual(s);
		}
		actor.stop();
	}
});
