import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousSharedProbe,
	resolveAutonomousSharedProbe,
} from "./paper-stop-autonomous-shared.js";
import type {
	AutonomousSharedProbeEvent,
	AutonomousSharedProbeState,
} from "./paper-stop-autonomous-shared.types.js";

export const autonomousSharedProbeMachine = setup({
	types: {
		context: {} as { control: AutonomousSharedProbeState },
		events: {} as AutonomousSharedProbeEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousSharedProbe(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, status: AutonomousSharedProbeState["phase"]) =>
			context.control.phase === status,
	},
}).createMachine({
	id: "autonomousSharedProbe",
	initial: "idle",
	context: () => ({ control: initialAutonomousSharedProbe() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		reserved: {},
		reading: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
				{ guard: { type: "phaseIs", params: "reserved" }, target: "reserved" },
				{
					guard: { type: "phaseIs", params: "reading" },
					target: "reading",
				},
				{ guard: { type: "phaseIs", params: "ended" }, target: "ended" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousSharedProbeActor() {
	return createActor(autonomousSharedProbeMachine);
}
