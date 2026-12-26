import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketClockCloud,
	resolveStopMarketClockCloud,
} from "./paper-stop-market-clock-cloud.js";
import type {
	StopMarketClockCloudEvent,
	StopMarketClockCloudState,
} from "./paper-stop-market-clock-cloud.types.js";
export const paperStopMarketClockCloudMachine = setup({
	types: {
		context: {} as { control: StopMarketClockCloudState },
		events: {} as StopMarketClockCloudEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketClockCloud(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketClockCloudState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketClockCloud",
	initial: "idle",
	context: () => ({ control: initialStopMarketClockCloud() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		reserved: {},
		pending: {},
		running: {},
		sealed: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "reserved" }, target: "reserved" },
				{ guard: { type: "statusIs", params: "pending" }, target: "pending" },
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "running" }, target: "running" },
				{
					guard: { type: "statusIs", params: "sealed" },
					target: "sealed",
				},
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopMarketClockCloudActor() {
	return createActor(paperStopMarketClockCloudMachine);
}
