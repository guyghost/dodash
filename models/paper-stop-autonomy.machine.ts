import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopAutonomy,
	resolvePaperStopAutonomy,
} from "./paper-stop-autonomy.js";
import type {
	AutonomyAttempt,
	PaperStopAutonomyEvent,
	PaperStopAutonomyState,
} from "./paper-stop-autonomy.types.js";

type Input = { plan: readonly AutonomyAttempt[] };
export const paperStopAutonomyMachine = setup({
	types: {
		context: {} as Input & { control: PaperStopAutonomyState },
		input: {} as Input,
		events: {} as PaperStopAutonomyEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopAutonomy(context.control, event, context.plan),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopAutonomyState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopAutonomy",
	initial: "idle",
	context: ({ input }) => ({
		plan: input.plan,
		control: initialPaperStopAutonomy(),
	}),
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
export function createPaperStopAutonomy(plan: readonly AutonomyAttempt[]) {
	return createActor(paperStopAutonomyMachine, { input: { plan } });
}
