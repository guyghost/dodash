import { expect, it } from "vitest";
import {
	initialPaperStopReplayCheckpoint,
	resolvePaperStopReplayCheckpoint,
} from "./paper-stop-autonomous-replay.js";
import { createPaperStopReplayCheckpoint } from "./paper-stop-autonomous-replay.machine.js";
import type { PaperStopReplayEvent } from "./paper-stop-autonomous-replay.types.js";

it("V4 actor mirrors the pure verifier through checkpoint, drain, STOP, late suffix and cold reset", () => {
	const binding = {
		manifest: "a".repeat(64),
		generation: 1,
		root: "b".repeat(64),
	};
	const tip = {
		seq: 12,
		head: "c".repeat(64),
		bookHash: "d".repeat(64),
		ackAt: 1,
	};
	const last = { ...tip, seq: 14, head: "f".repeat(64), ackAt: 2 };
	const open = { type: "OPEN", now: 0, binding, deadline: 3 } as const;
	const freeze = { type: "FREEZE", binding, tip: last, now: 2 } as const;
	const caught = {
		type: "CAUGHT_UP",
		binding,
		from: 12,
		parent: tip.head,
		tip: last,
		now: 2,
		complete: true,
	} as const;
	const events: PaperStopReplayEvent[] = [
		open,
		{
			type: "CHECKPOINT",
			binding,
			tip,
			now: 1,
			from: 0,
			parent: binding.root,
			complete: false,
		},
		freeze,
		{ type: "STOP", now: 2 },
		caught,
		{ type: "RESET", now: 3 },
		open,
		freeze,
		{ ...caught, from: 0, parent: binding.root },
	];
	const actor = createPaperStopReplayCheckpoint().start();
	let state = initialPaperStopReplayCheckpoint();
	try {
		for (const event of events) {
			state = resolvePaperStopReplayCheckpoint(state, event);
			actor.send(event);
			const snapshot = actor.getSnapshot();
			expect(snapshot.context.control).toEqual(state);
			expect(snapshot.value).toBe(state.status);
		}
		expect(state.status).toBe("checked");
	} finally {
		actor.stop();
	}
});
