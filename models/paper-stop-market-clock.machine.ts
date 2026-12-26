import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketClock,
	resolveStopMarketClock,
} from "./paper-stop-market-clock.js";
import type {
	StopMarketClockEvent,
	StopMarketClockState,
} from "./paper-stop-market-clock.types.js";
export const paperStopMarketClockMachine = setup({
	types: {
		context: {} as { control: StopMarketClockState },
		events: {} as StopMarketClockEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketClock(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketClockState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketClock",
	initial: "idle",
	context: () => ({ control: initialStopMarketClock() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		running: {},
		verifying: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "running" }, target: "running" },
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
export function createStopMarketClockActor() {
	return createActor(paperStopMarketClockMachine);
}
