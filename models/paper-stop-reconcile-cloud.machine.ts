import { assign, createActor, setup } from "xstate";
import {
	initialReconciliationTrial,
	resolveReconciliationTrial,
} from "./paper-stop-reconcile-cloud.js";
import type {
	ReconciliationTrialEvent,
	ReconciliationTrialState,
} from "./paper-stop-reconcile-cloud.types.js";
export const paperStopReconciliationTrialMachine = setup({
	types: {
		context: {} as { control: ReconciliationTrialState },
		events: {} as ReconciliationTrialEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolveReconciliationTrial(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: ReconciliationTrialState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopReconciliationTrial",
	initial: "idle",
	context: () => ({ control: initialReconciliationTrial() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		running12: {},
		waiting13: {},
		running13: {},
		settling: {},
		saved13: {},
		waiting14: {},
		running14: {},
		saved14: {},
		ended: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{
					guard: { type: "statusIs", params: "running12" },
					target: "running12",
				},
				{
					guard: { type: "statusIs", params: "waiting13" },
					target: "waiting13",
				},
				{
					guard: { type: "statusIs", params: "running13" },
					target: "running13",
				},
				{ guard: { type: "statusIs", params: "settling" }, target: "settling" },
				{ guard: { type: "statusIs", params: "saved13" }, target: "saved13" },
				{
					guard: { type: "statusIs", params: "waiting14" },
					target: "waiting14",
				},
				{
					guard: { type: "statusIs", params: "running14" },
					target: "running14",
				},
				{ guard: { type: "statusIs", params: "saved14" }, target: "saved14" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createReconciliationTrialActor() {
	return createActor(paperStopReconciliationTrialMachine);
}
