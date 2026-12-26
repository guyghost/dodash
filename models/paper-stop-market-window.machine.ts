import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketWindow,
	resolveStopMarketWindow,
} from "./paper-stop-market-window.js";
import type {
	StopMarketWindowEvent,
	StopMarketWindowState,
} from "./paper-stop-market-window.types.js";
export const paperStopMarketWindowMachine = setup({
	types: {
		context: {} as { control: StopMarketWindowState },
		events: {} as StopMarketWindowEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketWindow(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketWindowState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketWindow",
	initial: "idle",
	context: () => ({ control: initialStopMarketWindow() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		collecting: {},
		computing: {},
		observing: {},
		pricing: {},
		waiting: {},
		advancing: {},
		verifying: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{
					guard: { type: "statusIs", params: "collecting" },
					target: "collecting",
				},
				{
					guard: { type: "statusIs", params: "computing" },
					target: "computing",
				},
				{
					guard: { type: "statusIs", params: "observing" },
					target: "observing",
				},
				{ guard: { type: "statusIs", params: "pricing" }, target: "pricing" },
				{ guard: { type: "statusIs", params: "waiting" }, target: "waiting" },
				{
					guard: { type: "statusIs", params: "advancing" },
					target: "advancing",
				},
				{
					guard: { type: "statusIs", params: "verifying" },
					target: "verifying",
				},
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopMarketWindowActor() {
	return createActor(paperStopMarketWindowMachine);
}
