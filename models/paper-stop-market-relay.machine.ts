import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketRelay,
	resolveStopMarketRelay,
} from "./paper-stop-market-relay.js";
import type {
	StopMarketRelayEvent,
	StopMarketRelayState,
} from "./paper-stop-market-relay.types.js";
export const paperStopMarketRelayMachine = setup({
	types: {
		context: {} as { control: StopMarketRelayState },
		events: {} as StopMarketRelayEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketRelay(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketRelayState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketRelay",
	initial: "idle",
	context: () => ({ control: initialStopMarketRelay() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		computing: {},
		ready: {},
		verifying: {},
		ended: {},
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
				{ guard: { type: "statusIs", params: "ready" }, target: "ready" },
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
export function createStopMarketRelayActor() {
	return createActor(paperStopMarketRelayMachine);
}
