import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousLink,
	resolveAutonomousLink,
} from "./paper-stop-autonomous-link.js";
import type {
	LinkEvent,
	LinkState,
} from "./paper-stop-autonomous-link.types.js";

export const autonomousLinkMachine = setup({
	types: {
		context: {} as { control: LinkState },
		events: {} as LinkEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousLink(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, status: LinkState["phase"]) =>
			context.control.phase === status,
	},
}).createMachine({
	id: "autonomousLink",
	initial: "idle",
	context: () => ({ control: initialAutonomousLink() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		ready: {},
		reserving: {},
		stopping: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
				{ guard: { type: "phaseIs", params: "ready" }, target: "ready" },
				{
					guard: { type: "phaseIs", params: "reserving" },
					target: "reserving",
				},
				{ guard: { type: "phaseIs", params: "stopping" }, target: "stopping" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousLinkActor() {
	return createActor(autonomousLinkMachine);
}
