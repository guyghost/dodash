import { assign, createActor, setup } from "xstate";
import {
	initialStopReconciliation,
	resolveStopReconciliation,
} from "./paper-stop-reconcile.js";
import type {
	StopReconciliationEvent,
	StopReconciliationState,
} from "./paper-stop-reconcile.types.js";
export const paperStopReconciliationMachine = setup({
	types: {
		context: {} as { control: StopReconciliationState },
		events: {} as StopReconciliationEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveStopReconciliation(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: StopReconciliationState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopReconciliation",
	initial: "idle",
	context: () => ({ control: initialStopReconciliation() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		settled: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "settled" }, target: "settled" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createStopReconciliationActor() {
	return createActor(paperStopReconciliationMachine);
}
