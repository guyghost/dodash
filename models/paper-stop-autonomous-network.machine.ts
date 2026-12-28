import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousNetwork,
	resolveAutonomousNetwork,
} from "./paper-stop-autonomous-network.js";
import type {
	AutonomousNetworkEvent,
	AutonomousNetworkState,
} from "./paper-stop-autonomous-network.types.js";

export const autonomousNetworkMachine = setup({
	types: {
		context: {} as { control: AutonomousNetworkState },
		events: {} as AutonomousNetworkEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousNetwork(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, status: AutonomousNetworkState["phase"]) =>
			context.control.phase === status,
	},
}).createMachine({
	id: "autonomousNetwork",
	initial: "idle",
	context: () => ({ control: initialAutonomousNetwork() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		reserved: {},
		pending: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
				{ guard: { type: "phaseIs", params: "reserved" }, target: "reserved" },
				{ guard: { type: "phaseIs", params: "pending" }, target: "pending" },
				{ guard: { type: "phaseIs", params: "ended" }, target: "ended" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousNetworkActor() {
	return createActor(autonomousNetworkMachine);
}
