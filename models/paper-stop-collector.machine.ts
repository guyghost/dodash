import { assign, createActor, setup } from "xstate";
import {
	initialPaperStopCollector,
	resolvePaperStopCollector,
} from "./paper-stop-collector.js";
import type {
	PaperStopCollectorEvent,
	PaperStopCollectorState,
} from "./paper-stop-collector.types.js";
export const paperStopCollectorMachine = setup({
	types: {
		context: {} as { control: PaperStopCollectorState },
		events: {} as PaperStopCollectorEvent,
	},
	actions: {
		reduce: assign({
			control: ({ context, event }) =>
				resolvePaperStopCollector(context.control, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopCollectorState["status"]) =>
			context.control.status === status,
	},
}).createMachine({
	id: "paperStopCollector",
	initial: "idle",
	context: () => ({ control: initialPaperStopCollector() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		running: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "running" }, target: "running" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopCollector() {
	return createActor(paperStopCollectorMachine);
}
