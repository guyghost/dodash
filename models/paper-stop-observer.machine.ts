import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopObserver,
	type PaperStopObserverEvent,
	type PaperStopObserverState,
	resolvePaperStopObserver,
} from "./paper-stop-observer.js";

// One event, one reduction: never read the book again while choosing a state.
export const paperStopObserverMachine = setup({
	types: {
		context: {} as { observation: PaperStopObserverState },
		events: {} as PaperStopObserverEvent,
	},
	actions: {
		observe: assign({
			observation: ({ context, event }) =>
				resolvePaperStopObserver(context.observation, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopObserverState["status"]) =>
			context.observation.status === status,
	},
}).createMachine({
	id: "paperStopObserver",
	initial: "idle",
	context: () => ({ observation: initialPaperStopObserver() }),
	on: { "*": { target: ".dispatch", actions: "observe" } },
	states: {
		idle: {},
		watching: {},
		contact: {},
		ended: {},
		failed: {},
		halted: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "watching" }, target: "watching" },
				{ guard: { type: "statusIs", params: "contact" }, target: "contact" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});

export function createPaperStopObserver() {
	return createActor(paperStopObserverMachine);
}
