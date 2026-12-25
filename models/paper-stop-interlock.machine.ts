import { assign, createActor, setup } from "xstate";
import {
	initialStopInterlock,
	resolveStopInterlock,
} from "./paper-stop-interlock.js";
import type {
	StopInterlockEvent,
	StopInterlockState,
} from "./paper-stop-interlock.types.js";
export const paperStopInterlockMachine = setup({
	types: {
		context: {} as { control: StopInterlockState },
		events: {} as StopInterlockEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopInterlock(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopInterlockState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopInterlock",
	initial: "idle",
	context: () => ({ control: initialStopInterlock() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		computing: {},
		closed: {},
		flat: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{
					guard: { type: "statusIs", params: "computing" },
					target: "computing",
				},
				{ guard: { type: "statusIs", params: "closed" }, target: "closed" },
				{ guard: { type: "statusIs", params: "flat" }, target: "flat" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopInterlockActor() {
	return createActor(paperStopInterlockMachine);
}
