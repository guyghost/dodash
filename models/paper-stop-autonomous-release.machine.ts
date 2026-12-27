import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopAutonomousRelease,
	resolvePaperStopAutonomousRelease,
} from "./paper-stop-autonomous-release.js";
import type {
	PaperStopAutonomousReleaseEvent,
	PaperStopAutonomousReleaseState,
} from "./paper-stop-autonomous-release.types.js";

export const paperStopAutonomousReleaseMachine = setup({
	types: {
		context: {} as { control: PaperStopAutonomousReleaseState },
		events: {} as PaperStopAutonomousReleaseEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopAutonomousRelease(context.control, event),
		}),
	},
	guards: {
		statusIs: (
			{ context },
			status: PaperStopAutonomousReleaseState["status"],
		) => context.control.status === status,
	},
}).createMachine({
	id: "paperStopAutonomousRelease",
	initial: "idle",
	context: () => ({ control: initialPaperStopAutonomousRelease() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		checking: {},
		qualified: {},
		staged: {},
		dormant: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "checking" }, target: "checking" },
				{
					guard: { type: "statusIs", params: "qualified" },
					target: "qualified",
				},
				{ guard: { type: "statusIs", params: "staged" }, target: "staged" },
				{ guard: { type: "statusIs", params: "dormant" }, target: "dormant" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopAutonomousReleaseActor() {
	return createActor(paperStopAutonomousReleaseMachine);
}
