import { assign, createActor, setup } from "xstate";
import {
	initialAutonomousQualification,
	resolveAutonomousQualification,
} from "./paper-stop-autonomous-qualification.js";
import type {
	AutonomousQualificationEvent,
	AutonomousQualificationState,
} from "./paper-stop-autonomous-qualification.types.js";

export const autonomousQualificationMachine = setup({
	types: {
		context: {} as { control: AutonomousQualificationState },
		events: {} as AutonomousQualificationEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveAutonomousQualification(context.control, event),
		}),
	},
	guards: {
		phaseIs: ({ context }, status: AutonomousQualificationState["phase"]) =>
			context.control.phase === status,
	},
}).createMachine({
	id: "autonomousQualification",
	initial: "idle",
	context: () => ({ control: initialAutonomousQualification() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		reserved: {},
		starting: {},
		running: {},
		pending: {},
		checkpoint: {},
		sealed: {},
		stopping: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "phaseIs", params: "idle" }, target: "idle" },
				{ guard: { type: "phaseIs", params: "reserved" }, target: "reserved" },
				{ guard: { type: "phaseIs", params: "starting" }, target: "starting" },
				{ guard: { type: "phaseIs", params: "running" }, target: "running" },
				{ guard: { type: "phaseIs", params: "pending" }, target: "pending" },
				{
					guard: { type: "phaseIs", params: "checkpoint" },
					target: "checkpoint",
				},
				{ guard: { type: "phaseIs", params: "sealed" }, target: "sealed" },
				{ guard: { type: "phaseIs", params: "stopping" }, target: "stopping" },
				{ guard: { type: "phaseIs", params: "ended" }, target: "ended" },
				{ guard: { type: "phaseIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createAutonomousQualificationActor() {
	return createActor(autonomousQualificationMachine);
}
