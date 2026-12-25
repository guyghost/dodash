import { assign, createActor, setup } from "xstate";
import {
	initialStopDepthSettlement,
	resolveStopDepthSettlement,
} from "./paper-stop-depth-settlement.js";
import type {
	StopDepthSettlementEvent,
	StopDepthSettlementState,
} from "./paper-stop-depth-settlement.types.js";
export const paperStopDepthSettlementMachine = setup({
	types: {
		context: {} as { control: StopDepthSettlementState },
		events: {} as StopDepthSettlementEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopDepthSettlement(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopDepthSettlementState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopDepthSettlement",
	initial: "idle",
	context: () => ({ control: initialStopDepthSettlement() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		pricing: {},
		ready: {},
		advancing: {},
		resumed: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{ guard: { type: "statusIs", params: "pricing" }, target: "pricing" },
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "ready" }, target: "ready" },
				{
					guard: { type: "statusIs", params: "advancing" },
					target: "advancing",
				},
				{ guard: { type: "statusIs", params: "resumed" }, target: "resumed" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopDepthSettlementActor() {
	return createActor(paperStopDepthSettlementMachine);
}
