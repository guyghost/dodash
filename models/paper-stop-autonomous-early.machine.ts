import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousEarly,
	resolveAutonomousEarly,
} from "./paper-stop-autonomous-early.js";
import type {
	AutonomousEarlyEvent,
	AutonomousEarlyState,
} from "./paper-stop-autonomous-early.types.js";

export const autonomousEarlyMachine = setup({
	types: {
		context: {} as { control: AutonomousEarlyState },
		events: {} as AutonomousEarlyEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousEarly(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, phase: AutonomousEarlyState["phase"]) =>
			context.control.phase === phase,
	},
}).createMachine({
	id: "autonomousEarly",
	initial: "idle",
	context: () => ({ control: initialAutonomousEarly() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		staged: {},
		locked: {},
		planned: {},
		pending: {},
		running: {},
		verifying: {},
		sealed: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "phaseIs", params: "staged" }, target: "staged" },
				{ guard: { type: "phaseIs", params: "locked" }, target: "locked" },
				{ guard: { type: "phaseIs", params: "planned" }, target: "planned" },
				{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
				{ guard: { type: "phaseIs", params: "pending" }, target: "pending" },
				{
					guard: { type: "phaseIs", params: "running" },
					target: "running",
				},
				{
					guard: { type: "phaseIs", params: "verifying" },
					target: "verifying",
				},
				{ guard: { type: "phaseIs", params: "sealed" }, target: "sealed" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousEarlyActor() {
	return createActor(autonomousEarlyMachine);
}
