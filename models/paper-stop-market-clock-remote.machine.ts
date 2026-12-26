import { assign, createActor, setup } from "xstate";
import {
	initialStopMarketClockRemote,
	resolveStopMarketClockRemote,
} from "./paper-stop-market-clock-remote.js";
import type {
	StopMarketClockRemoteEvent,
	StopMarketClockRemoteProfile,
	StopMarketClockRemoteState,
} from "./paper-stop-market-clock-remote.types.js";

function machine(profile: StopMarketClockRemoteProfile) {
	return setup({
		types: {
			context: {} as { control: StopMarketClockRemoteState },
			events: {} as StopMarketClockRemoteEvent,
		},
		actions: {
			reduce: assign({
				control: ({ context, event }) =>
					resolveStopMarketClockRemote(context.control, event, profile),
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
					{
						guard: { type: "statusIs", params: "reserved" },
						target: "reserved",
					},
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
}
export const paperStopMarketClockRemoteMachine = machine("clock-remote");
export function createStopMarketClockRemoteActor(
	profile: StopMarketClockRemoteProfile = "clock-remote",
) {
	return createActor(
		profile === "clock-remote"
			? paperStopMarketClockRemoteMachine
			: machine(profile),
	);
}
