import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopRestore,
	resolvePaperStopRestore,
} from "./paper-stop-restore.js";
import type {
	PaperStopRestoreEvent,
	PaperStopRestoreState,
} from "./paper-stop-restore.types.js";
export const paperStopRestoreMachine = setup({
	types: {
		context: {} as { control: PaperStopRestoreState },
		input: {} as PaperStopRestoreState | undefined,
		events: {} as PaperStopRestoreEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopRestore(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopRestoreState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopRestore",
	initial: "dispatch",
	context: ({ input }) => ({ control: input ?? initialPaperStopRestore() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		computing12: {},
		saved: {},
		offline: {},
		computing13: {},
		restored: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{
					guard: { type: "statusIs", params: "computing12" },
					target: "computing12",
				},
				{ guard: { type: "statusIs", params: "saved" }, target: "saved" },
				{ guard: { type: "statusIs", params: "offline" }, target: "offline" },
				{
					guard: { type: "statusIs", params: "computing13" },
					target: "computing13",
				},
				{ guard: { type: "statusIs", params: "restored" }, target: "restored" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopRestore(input?: PaperStopRestoreState) {
	return createActor(paperStopRestoreMachine, { input });
}
