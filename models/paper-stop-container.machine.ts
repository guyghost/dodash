import { assign, createActor, setup } from "xstate";
import {
	initialContainerProbe,
	resolveContainerProbe,
} from "./paper-stop-container.js";
import type {
	ContainerProbeEvent,
	ContainerProbeState,
} from "./paper-stop-container.types.js";
export const containerProbeMachine = setup({
	types: {
		context: {} as { control: ContainerProbeState },
		events: {} as ContainerProbeEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveContainerProbe(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: ContainerProbeState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "containerProbe",
	initial: "idle",
	context: () => ({ control: initialContainerProbe() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		running: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "running" }, target: "running" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createContainerProbe() {
	return createActor(containerProbeMachine);
}
