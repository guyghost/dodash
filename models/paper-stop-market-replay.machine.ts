import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketReplay,
	resolveStopMarketReplay,
} from "./paper-stop-market-replay.js";
import type {
	StopMarketReplayEvent,
	StopMarketReplayState,
} from "./paper-stop-market-replay.types.js";
export const paperStopMarketReplayMachine = setup({
	types: {
		context: {} as { control: StopMarketReplayState },
		events: {} as StopMarketReplayEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopMarketReplay(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopMarketReplayState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopMarketReplay",
	initial: "idle",
	context: () => ({ control: initialStopMarketReplay() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		collecting: {},
		computing: {},
		observing: {},
		replaying: {},
		ended: {},
		failed: {},
		halted: {},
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
				{
					guard: { type: "statusIs", params: "replaying" },
					target: "replaying",
				},
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopMarketReplayActor() {
	return createActor(paperStopMarketReplayMachine);
}
