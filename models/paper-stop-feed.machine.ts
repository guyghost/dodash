import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopFeed,
	resolvePaperStopFeed,
} from "./paper-stop-feed.js";
import type {
	PaperStopFeedEvent,
	PaperStopFeedState,
} from "./paper-stop-feed.types.js";

export const paperStopFeedMachine = setup({
	types: {
		context: {} as { feed: PaperStopFeedState },
		input: {} as { productId: string },
		events: {} as PaperStopFeedEvent,
	},
	actions: {
		reduce: assign({
			feed: ({ context, event }) => resolvePaperStopFeed(context.feed, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopFeedState["status"]) =>
			context.feed.status === status,
	},
}).createMachine({
	id: "paperStopFeed",
	initial: "dispatch",
	context: ({ input }) => ({ feed: initialPaperStopFeed(input.productId) }),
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
export function createPaperStopFeedActor(productId: string) {
	return createActor(paperStopFeedMachine, { input: { productId } });
}
