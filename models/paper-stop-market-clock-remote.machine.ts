import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "./paper-stop-market-clock-remote.js";
import type {
	StopMarketClockRemoteEvent,
	StopMarketClockRemoteState,
} from "./paper-stop-market-clock-remote.types.js";
export const paperStopMarketClockRemoteMachine = setup({
	types: {
		context: {} as { control: StopMarketClockRemoteState },
		events: {} as StopMarketClockRemoteEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketClockRemote(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketClockRemoteState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketClockRemote",
	initial: "idle",
	context: () => ({ control: initialStopMarketClockRemote() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		reserved: {},
		running: {},
		closing: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "reserved" }, target: "reserved" },
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "running" }, target: "running" },
				{
					guard: { type: "statusIs", params: "closing" },
					target: "closing",
				},
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopMarketClockRemoteActor() {
	return createActor(paperStopMarketClockRemoteMachine);
}
