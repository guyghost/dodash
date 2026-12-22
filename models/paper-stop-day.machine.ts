import { assign, createActor, setup } from "xstate";
import { initialPaperStopDay, resolvePaperStopDay } from "./paper-stop-day.js";
import type {
	PaperStopDayEvent,
	PaperStopDayState,
} from "./paper-stop-day.types.js";

export const paperStopDayMachine = setup({
	types: {
		context: {} as { day: PaperStopDayState },
		events: {} as PaperStopDayEvent,
	},
	actions: {
		reduce: assign({
			day: ({ context, event }) => resolvePaperStopDay(context.day, event),
		}),
	},
	guards: {
		statusIs: ({ context }, status: PaperStopDayState["status"]) =>
			context.day.status === status,
	},
}).createMachine({
	id: "paperStopDay",
	initial: "idle",
	context: () => ({ day: initialPaperStopDay() }),
	on: { "*": { target: ".dispatch", actions: "reduce" } },
	states: {
		idle: {},
		waiting: {},
		pending: {},
		ended: {},
		halted: {},
		failed: {},
		dispatch: {
			always: [
				{ guard: { type: "statusIs", params: "idle" }, target: "idle" },
				{ guard: { type: "statusIs", params: "waiting" }, target: "waiting" },
				{ guard: { type: "statusIs", params: "pending" }, target: "pending" },
				{ guard: { type: "statusIs", params: "ended" }, target: "ended" },
				{ guard: { type: "statusIs", params: "halted" }, target: "halted" },
				{ target: "failed" },
			],
		},
	},
});
export function createPaperStopDay() {
	return createActor(paperStopDayMachine);
}
