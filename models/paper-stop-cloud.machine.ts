import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopCloud,
	resolvePaperStopCloud,
} from "./paper-stop-cloud.js";
import type {
	PaperStopCloudEvent,
	PaperStopCloudState,
} from "./paper-stop-cloud.types.js";

export const paperStopCloudMachine = setup({
	types: {
		context: {} as { cloud: PaperStopCloudState },
		input: {} as { sessionId: string; productId: string },
		events: {} as PaperStopCloudEvent,
	},
	actions: {
		reduce: assign({
			cloud: ({ context, event }) =>
				resolvePaperStopCloud(context.cloud, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopCloudState["status"]) =>
			context.cloud.status === status,
	},
}).createMachine({
	id: "paperStopCloud",
	initial: "dispatch",
	context: ({ input }) => ({
		cloud: initialPaperStopCloud(input.sessionId, input.productId),
	}),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		watching: {},
		flat: {},
		pending: {},
		ended: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{ guard: { type: "statusIs", params: "flat" }, target: "flat" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ guard: { type: "statusIs", params: "pending" }, target: "pending" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopCloud(sessionId: string, productId: string) {
	return createActor(paperStopCloudMachine, {
		input: { sessionId, productId },
	});
}
