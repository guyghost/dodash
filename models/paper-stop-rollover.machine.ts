import { assign, createActor, setup } from "xstate";
import {
	initialStopRollover,
	resolveStopRollover,
} from "./paper-stop-rollover.js";
import type {
	StopRolloverEvent,
	StopRolloverState,
} from "./paper-stop-rollover.types.js";
export const paperStopRolloverMachine = setup({
	types: {
		context: {} as { control: StopRolloverState },
		events: {} as StopRolloverEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopRollover(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopRolloverState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopRollover",
	initial: "idle",
	context: () => ({ control: initialStopRollover() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		ready: {},
		advancing: {},
		saving: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "ready" }, target: "ready" },
				{
					guard: { type: "statusIs", params: "advancing" },
					target: "advancing",
				},
				{ guard: { type: "statusIs", params: "saving" }, target: "saving" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopRolloverActor() {
	return createActor(paperStopRolloverMachine);
}
