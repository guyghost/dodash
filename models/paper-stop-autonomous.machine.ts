import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopAutonomous,
	resolvePaperStopAutonomous,
} from "./paper-stop-autonomous.js";
import type {
	PaperStopAutonomousEvent,
	PaperStopAutonomousState,
} from "./paper-stop-autonomous.types.js";

export const paperStopAutonomousMachine = setup({
	types: {
		context: {} as { control: PaperStopAutonomousState },
		events: {} as PaperStopAutonomousEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopAutonomous(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopAutonomousState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopAutonomous",
	initial: "idle",
	context: () => ({ control: initialPaperStopAutonomous() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		waiting: {},
		watching: {},
		collecting: {},
		computing: {},
		ready: {},
		verifying: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "waiting" }, target: "waiting" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{
					guard: { type: "statusIs", params: "collecting" },
					target: "collecting",
				},
				{
					guard: { type: "statusIs", params: "computing" },
					target: "computing",
				},
				{ guard: { type: "statusIs", params: "ready" }, target: "ready" },
				{
					guard: { type: "statusIs", params: "verifying" },
					target: "verifying",
				},
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopAutonomousActor() {
	return createActor(paperStopAutonomousMachine);
}
