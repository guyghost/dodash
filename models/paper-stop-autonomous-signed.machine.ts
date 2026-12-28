import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousSignedDay,
	resolveAutonomousSignedDay,
} from "./paper-stop-autonomous-signed.js";
import type {
	AutonomousSignedDayEvent,
	AutonomousSignedDayState,
} from "./paper-stop-autonomous-signed.types.js";

export const autonomousSignedDayMachine = setup({
	types: {
		context: {} as { control: AutonomousSignedDayState },
		events: {} as AutonomousSignedDayEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousSignedDay(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, phase: AutonomousSignedDayState["phase"]) =>
			context.control.phase === phase,
	},
}).createMachine({
	id: "autonomousSignedDay",
	initial: "idle",
	context: () => ({ control: initialAutonomousSignedDay() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		pending: {},
		running: {},
		verifying: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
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
				{ guard: { type: "phaseIs", params: "ended" }, target: "ended" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousSignedDayActor() {
	return createActor(autonomousSignedDayMachine);
}
