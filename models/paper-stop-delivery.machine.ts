import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopDelivery,
	resolvePaperStopDelivery,
} from "./paper-stop-delivery.js";
import type {
	PaperStopDeliveryEvent,
	PaperStopDeliveryState,
} from "./paper-stop-delivery.types.js";

export const paperStopDeliveryMachine = setup({
	types: {
		context: {} as { delivery: PaperStopDeliveryState },
		events: {} as PaperStopDeliveryEvent,
	},
	actions: {
		reduce: assign({
			delivery: ({ context, event }) =>
				resolvePaperStopDelivery(context.delivery, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopDeliveryState["status"]) =>
			context.delivery.status === status,
	},
}).createMachine({
	id: "paperStopDelivery",
	initial: "idle",
	context: () => ({ delivery: initialPaperStopDelivery() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		ready: {},
		pending: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "ready" }, target: "ready" },
				{ guard: { type: "statusIs", params: "pending" }, target: "pending" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopDelivery() {
	return createActor(paperStopDeliveryMachine);
}
