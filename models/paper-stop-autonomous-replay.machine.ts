import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopReplayCheckpoint,
	resolvePaperStopReplayCheckpoint,
} from "./paper-stop-autonomous-replay.js";
import type {
	PaperStopReplayCheckpoint,
	PaperStopReplayEvent,
} from "./paper-stop-autonomous-replay.types.js";
export const paperStopReplayCheckpointMachine = setup({
	types: {
		context: {} as { control: PaperStopReplayCheckpoint },
		events: {} as PaperStopReplayEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopReplayCheckpoint(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopReplayCheckpoint["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopReplayCheckpoint",
	initial: "idle",
	context: () => ({ control: initialPaperStopReplayCheckpoint() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		following: {},
		draining: {},
		checked: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{
					guard: { type: "statusIs", params: "following" },
					target: "following",
				},
				{ guard: { type: "statusIs", params: "draining" }, target: "draining" },
				{ guard: { type: "statusIs", params: "checked" }, target: "checked" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopReplayCheckpoint() {
	return createActor(paperStopReplayCheckpointMachine);
}
