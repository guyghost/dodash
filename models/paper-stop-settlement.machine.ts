import { assign, createActor, setup } from "xstate";
import {
	initialStopSettlement,
	resolveStopSettlement,
} from "./paper-stop-settlement.js";
import type {
	StopSettlementEvent,
	StopSettlementState,
} from "./paper-stop-settlement.types.js";
export const paperStopSettlementMachine = setup({
	types: {
		context: {} as { control: StopSettlementState },
		events: {} as StopSettlementEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopSettlement(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopSettlementState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopSettlement",
	initial: "idle",
	context: () => ({ control: initialStopSettlement() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		prepared: {},
		settled: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "prepared" }, target: "prepared" },
				{ guard: { type: "statusIs", params: "settled" }, target: "settled" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopSettlementActor() {
	return createActor(paperStopSettlementMachine);
}
