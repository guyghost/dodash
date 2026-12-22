import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopContinuity,
	resolvePaperStopContinuity,
} from "./paper-stop-continuity.js";
import type {
	PaperStopContinuityEvent,
	PaperStopContinuityState,
} from "./paper-stop-continuity.types.js";

export const paperStopContinuityMachine = setup({
	types: {
		context: {} as { relay: PaperStopContinuityState },
		input: {} as { productId: string },
		events: {} as PaperStopContinuityEvent,
	},
	actions: {
		reduce: assign({
			relay: ({ context, event }) =>
				resolvePaperStopContinuity(context.relay, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopContinuityState["status"]) =>
			context.relay.status === status,
	},
}).createMachine({
	id: "paperStopContinuity",
	initial: "dispatch",
	context: ({ input }) => ({
		relay: initialPaperStopContinuity(input.productId),
	}),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		flat: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{ guard: { type: "statusIs", params: "flat" }, target: "flat" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopContinuity(productId: string) {
	return createActor(paperStopContinuityMachine, { input: { productId } });
}
